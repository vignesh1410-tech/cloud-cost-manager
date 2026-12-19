// Applies the saved theme before first paint. "system" (default) follows the OS setting.
(function () {
  try {
    var t = localStorage.getItem("ccm-theme");
    if (t === "light" || t === "dark") document.documentElement.setAttribute("data-theme", t);
  } catch (e) {
    /* storage blocked: follow the OS */
  }
})();
