/* Push-only worker. No fetch handler: no API, auth, or admin data is cached. */
self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data?.text() || "You have an admin notification." }; }
  event.waitUntil((async () => {
    await self.registration.showNotification(data.title || "YesFashion Admin", {
      body: data.body || "There is an admin notification.",
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: data.tag || "admin-notification",
      vibrate: [180, 90, 180],
      data: { url: data.url || "/admin" },
    });
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    clients.forEach((client) => client.postMessage({ type: "store:new-order-push" }));
  })());
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const requested = event.notification.data?.url || "/admin";
  event.waitUntil((async () => {
    const target = new URL(requested, self.location.origin);
    if (target.origin !== self.location.origin || !target.pathname.startsWith("/admin")) target.href = new URL("/admin", self.location.origin).href;
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of clients) {
      if ("focus" in client) { await client.focus(); client.navigate(target.href); return; }
    }
    if (self.clients.openWindow) await self.clients.openWindow(target.href);
  })());
});