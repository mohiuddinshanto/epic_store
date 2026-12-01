/* Store order push worker. */
self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data?.text() || "A new order was placed." }; }
  event.waitUntil((async () => {
    await self.registration.showNotification(data.title || "নতুন অর্ডার এসেছে", {
      body: data.body || "অ্যাডমিন প্যানেলে অর্ডারটি দেখুন।",
      icon: "/app-icon.svg",
      badge: "/app-icon.svg",
      tag: data.tag || "new-order",
      vibrate: [180, 90, 180],
      data: { url: data.url || "/admin" },
    });
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    clients.forEach((client) => client.postMessage({ type: "store:new-order-push" }));
  })());
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data?.url || "/admin";
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of clients) {
      if ("focus" in client) { await client.focus(); client.navigate(url); return; }
    }
    if (self.clients.openWindow) await self.clients.openWindow(url);
  })());
});
