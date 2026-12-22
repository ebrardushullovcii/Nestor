(() => {
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const $ = (q, root = document) => root.querySelector(q);
  const $$ = (q, root = document) => [...root.querySelectorAll(q)];

  /* The landscape: far things move slower. Only while the first screen is in view. */
  const scene = $("[data-scene]"),
    film = $("[data-film-rise]"),
    layers = $$("[data-rise]").map((el) => [el, Number(el.dataset.rise)]);
  const top = $("[data-top]"),
    evening = $(".evening");
  let queued = false;
  const paint = () => {
    queued = false;
    const y = scrollY;
    top.classList.toggle("top--solid", y > 24);
    const e = evening.getBoundingClientRect();
    top.classList.toggle(
      "top--dark",
      e.top + innerWidth * 0.12 < 60 && e.bottom > 60,
    );
    if (calm || y > scene.offsetTop + scene.offsetHeight) return;
    for (const [el, k] of layers)
      el.style.setProperty("--y", `${(y * k).toFixed(1)}px`);
    const t = Math.min(1, y / 420),
      ease = 1 - (1 - t) * (1 - t);
    film.style.setProperty("--lift", `${((1 - ease) * 26).toFixed(1)}px`);
    film.style.setProperty("--grow", (0.955 + ease * 0.045).toFixed(4));
  };
  const queue = () => {
    if (!queued) {
      queued = true;
      requestAnimationFrame(paint);
    }
  };
  addEventListener("scroll", queue, { passive: true });
  addEventListener("resize", queue, { passive: true });
  paint();

  /* Silent clips play only while someone can see them. */
  const play = (v) => {
    if (!calm) v.play().catch(() => {});
  };
  const loop = $("[data-loop]");
  if (calm) {
    loop.removeAttribute("autoplay");
    loop.pause();
  }
  new IntersectionObserver(
    ([x]) => (x.isIntersecting ? play(loop) : loop.pause()),
    { threshold: 0.05 },
  ).observe(loop);

  /* How it works: the step in the middle of the screen picks the clip and adds its stone. */
  const steps = $$("[data-step]"),
    clips = $$("[data-clip]"),
    stones = $$("[data-stone]"),
    viewer = $(".viewer__frame");
  let now = 0,
    look = "light",
    current = clips[0],
    seen = false;
  const find = (n, l) =>
    clips.find((c) => Number(c.dataset.clip) === n && c.dataset.look === l);
  // Stills load only when they are about to be needed.
  const ready = (v) => {
    if (v.dataset.poster && !v.poster) v.poster = v.dataset.poster;
  };
  const stage = (v, from) => {
    current = v;
    ready(v);
    // Keep the last clip on screen until the next one is really moving.
    const swap = () => {
      if (v !== current || v.classList.contains("on")) return;
      clips.forEach((c) => c.classList.toggle("on", c === v));
      setTimeout(
        () =>
          clips.forEach((c) => {
            if (c !== current && !c.classList.contains("on")) c.pause();
          }),
        600,
      );
    };
    if (calm || !seen) return swap();
    const start = () => {
      if (v !== current) return;
      v.currentTime = from ? from.currentTime : 0;
      v.play().then(() => {
        // Loading took a moment, and the other look kept playing meanwhile.
        if (from && v === current) v.currentTime = from.currentTime;
        swap();
      }, swap);
    };
    v.preload = "auto";
    if (v.readyState) start();
    else {
      v.addEventListener("loadedmetadata", start, { once: true });
      v.load();
    }
    setTimeout(swap, 900);
  };
  const show = (n) => {
    if (n === now) return;
    now = n;
    steps.forEach((el) =>
      el.classList.toggle("on", Number(el.dataset.step) === n),
    );
    stones.forEach((el) =>
      el.classList.toggle("on", Number(el.dataset.stone) <= n),
    );
    stage(find(n, look));
    const next = find(n + 1, look);
    if (next && seen) {
      ready(next);
      next.preload = "auto";
    }
  };
  // Light or dark: the same moment of the same clip, in the other look.
  $$('[name="look"]').forEach((input) =>
    input.addEventListener("change", () => {
      look = input.value;
      viewer.dataset.look = look;
      stage(find(now, look), current);
    }),
  );
  const small = matchMedia("(max-width: 860px)"),
    tall = () => document.documentElement.clientHeight;
  const pick = () => {
    const line = small.matches ? tall() * 0.72 : tall() / 2;
    let best = 1,
      gap = Infinity;
    for (const el of steps) {
      const r = el.getBoundingClientRect(),
        d = Math.abs(
          (small.matches ? r.top + 70 : r.top + r.height / 2) - line,
        );
      if (d < gap) {
        gap = d;
        best = Number(el.dataset.step);
      }
    }
    show(best);
  };
  addEventListener(
    "scroll",
    () => {
      if (seen) pick();
    },
    { passive: true },
  );
  new IntersectionObserver(
    ([x]) => {
      seen = x.isIntersecting;
      if (seen) {
        pick();
        play(current);
      } else current.pause();
    },
    { rootMargin: "200px 0px" },
  ).observe(viewer);
  pick();

  /* Films open where they are and grow into the screen, with sound. */
  const theater = $("#theater"),
    screen = $("video", theater);
  const films = {
    nestor: "assets/film/nestor",
    tuesday: "assets/film/tuesday",
  };
  let from = null;
  const grow = (el, back) => {
    const a = el.getBoundingClientRect(),
      b = theater.getBoundingClientRect(),
      s = a.width / b.width;
    const small = {
      transform: `translate(${a.left + a.width / 2 - b.left - b.width / 2}px, ${a.top + a.height / 2 - b.top - b.height / 2}px) scale(${s})`,
      opacity: back ? 0 : 0.4,
    };
    return screen.animate(
      back
        ? [{ transform: "none", opacity: 1 }, small]
        : [small, { transform: "none", opacity: 1 }],
      {
        duration: calm ? 0 : back ? 280 : 520,
        easing: "cubic-bezier(.22,1,.36,1)",
      },
    );
  };
  const close = () => {
    if (!theater.open) return;
    screen.pause();
    grow(from, true).finished.finally(() => {
      theater.close();
      from.focus({ preventScroll: true });
      if (from.contains(loop)) play(loop);
    });
  };
  $$("[data-film]").forEach((button) =>
    button.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey) return;
      event.preventDefault();
      const src = `${films[button.dataset.film]}.mp4`;
      if (screen.getAttribute("src") !== src) {
        screen.src = src;
        screen.poster = `${films[button.dataset.film]}.webp`;
      }
      from = button;
      screen.currentTime = 0;
      loop.pause();
      theater.showModal();
      grow(button, false);
      screen.play().catch(() => {});
    }),
  );
  $("[data-close]").addEventListener("click", close);
  theater.addEventListener("cancel", (e) => {
    e.preventDefault();
    close();
  });
  theater.addEventListener("click", (e) => {
    if (e.target === theater) close();
  });

  /* Early access: posted to Netlify Forms. Without JS the form posts normally. */
  $$("[data-signup]").forEach((form) =>
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const status = $(".form-status", form),
        button = $('button[type="submit"]', form);
      button.disabled = true;
      try {
        const response = await fetch("/", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams(new FormData(form)).toString(),
        });
        if (!response.ok) throw new Error(String(response.status));
        form.reset();
        status.textContent =
          "Thank you. We will write to you when you can try Nestor.";
      } catch {
        status.textContent =
          "That did not go through. Please try again in a moment.";
      } finally {
        button.disabled = false;
      }
    }),
  );
})();
