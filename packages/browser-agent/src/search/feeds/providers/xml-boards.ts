import type { XmlBoard, PublicBoardRule } from "../board-rule";

function xmlBoard(xml: XmlBoard): PublicBoardRule {
  const endpoint = `https://{board}${xml.path}`;
  const tenant = (url: URL) => {
    const [label, ...domain] = url.hostname.split(".");
    return label &&
      label !== "www" &&
      label !== "app" &&
      xml.hosts.includes(`*.${domain.join(".")}`)
      ? url.hostname
      : null;
  };
  return {
    provider: xml.provider,
    hosts: xml.hosts,
    endpoint,
    xml,
    metadata: null,
    items: null,
    pageSize: 0,
    listsOnlyActiveOpenings: true,
    matchBoard(url) {
      return xml.boardPath.test(url.pathname) ? tenant(url) : null;
    },
    matchPosting(url) {
      const board = tenant(url);
      const postingId = xml.postingPath.exec(url.pathname)?.[1];
      if (!board || !postingId) return null;
      return {
        board,
        postingId,
        apiUrl: endpoint.replace("{board}", board),
        boardMode: "board_list",
      };
    },
  };
}

export const PERSONIO: PublicBoardRule = xmlBoard({
  provider: "personio",
  hosts: ["*.jobs.personio.de", "*.jobs.personio.com"],
  path: "/xml",
  boardPath: /^\/(?:xml\/?)?$/u,
  postingPath: /^\/job\/(\d+)\/?$/u,
  // Some boards return every position but no descriptions in the default locale.
  alternateDescriptions: "?language=en",
  rows(root, url) {
    if (
      root.name !== "workzag-jobs" ||
      root.text.trim() ||
      root.children.some((child) => child.name !== "position")
    )
      throw new Error("Expected a positions feed.");
    const positions = root.all("position");
    // A position can omit its legal entity. Use the tenant name only
    // when the feed itself publishes it as an employer name.
    const tenant = url.hostname.split(".")[0];
    const brand = positions
      .map((job) => job.value("subcompany").split(" ")[0])
      .find((name) => name?.toLowerCase() === tenant);
    return positions.map((job) => {
      const id = job.value("id");
      if (!/^\d+$/u.test(id)) throw new Error("Missing position ID.");
      const jobUrl = new URL(`/job/${id}`, url).href;
      const offices = job.child("additionalOffices")?.all("office") ?? [];
      const sections =
        job.child("jobDescriptions")?.all("jobDescription") ?? [];
      return {
        id,
        jobUrl,
        applyUrl: jobUrl,
        title: job.value("name"),
        company_name: job.value("subcompany") || brand || "",
        categories: {
          allLocations: [
            job.value("office"),
            ...offices.map((office) => office.text.trim()),
          ],
        },
        department: job.value("department"),
        employmentType: job.value("employmentType"),
        publishedAt: job.value("createdAt"),
        metadata: job.metadata(
          "department",
          "recruitingCategory",
          "seniority",
          "schedule",
          "occupation",
          "occupationCategory",
          "yearsOfExperience",
          "keywords",
        ),
        lists: sections
          .map((section) => ({
            text: section.value("name"),
            content: section.child("value")?.text.trim() ?? "",
          }))
          .filter((section) => section.content),
      };
    });
  },
});

export const TEAMTAILOR: PublicBoardRule = xmlBoard({
  provider: "teamtailor",
  hosts: ["*.teamtailor.com"],
  path: "/jobs.rss",
  boardPath: /^\/(?:jobs(?:\.rss)?\/?)?$/u,
  postingPath: /^\/jobs\/(\d+)(?:-[^/]+)?(?:\/applications\/new)?\/?$/u,
  rows(root, url) {
    const channel = root.child("channel");
    if (
      root.name !== "rss" ||
      root.text.trim() ||
      root.children.length !== 1 ||
      !channel ||
      channel.text.trim() ||
      !channel.value("title") ||
      channel.children.some(
        (child) => child.name.toLowerCase() === "item" && child.name !== "item",
      )
    )
      throw new Error("Expected an RSS channel.");
    const company = channel.value("title");
    const workModes = new Map([
      ["none", "onsite"],
      ["true", "remote"],
      ["fully", "remote"],
      ["fully_remote", "remote"],
      ["false", ""],
    ]);
    return channel.all("item").map((job) => {
      const link = new URL(job.value("link"), url);
      const id = this.postingPath.exec(link.pathname)?.[1];
      if (!id || !/^https?:$/u.test(link.protocol))
        throw new Error("Invalid RSS posting link.");
      const locations = (job.child("tt:locations") ?? job).all("tt:location");
      const remote = (
        job.value("remoteStatus") || job.value("tt:remote")
      ).toLowerCase();
      const published = Date.parse(job.value("pubDate"));
      return {
        id,
        jobUrl: link.href,
        applyUrl: link.href,
        title: job.value("title"),
        company_name: company,
        categories: {
          allLocations: locations.map((place) => {
            const parts = [
              place.value("tt:name"),
              place.value("tt:city"),
              place.value("tt:country"),
            ];
            return (
              [...new Set(parts.filter(Boolean))].join(", ") ||
              place.text.trim()
            );
          }),
        },
        department: job.value("tt:department"),
        workplaceType: workModes.get(remote) ?? remote,
        metadata: job.metadata(
          "tt:department",
          "tt:role",
          "tt:division",
          "tt:remote",
          "remoteStatus",
        ),
        publishedAt: Number.isFinite(published)
          ? new Date(published).toISOString()
          : null,
        lists: [
          { text: "", content: job.child("description")?.text.trim() ?? "" },
        ],
      };
    });
  },
});
