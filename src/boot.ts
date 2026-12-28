/* Synchronous pre-paint boot script (loaded in <head> before <body> paints).
   Marks the document as loading so the unfitted fallback HTML never flashes
   before Oswald and the first Pretext composition pass finish. When JS is
   disabled this script never runs and the static page renders immediately. */
(() => {
  const root = document.documentElement;
  root.classList.add("is-loading");
  const timer = window.setTimeout(() => {
    root.classList.remove("is-loading", "is-morphing");
    root.classList.add("is-ready");
  }, 4000);
  (window as unknown as { __labelBootTimer?: number }).__labelBootTimer = timer;
})();
