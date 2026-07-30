/**
 * Produces a fixed, data-free script that nudges Vue Router through a known
 * public route and back to its current in-memory route. Only a boolean leaves
 * the service renderer; URLs, route state and DOM contents never cross the
 * Electron boundary.
 */
export function serviceSpaRouteNudgeScript(): string {
  return `(async () => {
    const root = document.getElementById("app");
    if (root && root.childElementCount > 0) return true;
    const vueApp = root && root.__vue_app__;
    const router = vueApp && vueApp.config && vueApp.config.globalProperties
      ? vueApp.config.globalProperties.$router
      : null;
    const route = router && router.currentRoute ? router.currentRoute.value : null;
    const original = route && typeof route.fullPath === "string" ? route.fullPath : "";
    if (!router || typeof router.replace !== "function" || !original.startsWith("/")) return false;
    try {
      if (typeof router.isReady === "function") await router.isReady();
      const target = original.split("?")[0] === "/login"
        ? { path: "/login", query: { __sub2api_desktop_recover: "1" } }
        : "/login";
      await router.replace(target);
      await new Promise((resolve) => setTimeout(resolve, 150));
      await router.replace(original);
      return true;
    } catch {
      return false;
    }
  })()`;
}
