export const jobsText = (count: number, capped = false) =>
  `${count.toLocaleString()}${capped ? "+" : ""} ${count === 1 ? "job" : "jobs"}`;
