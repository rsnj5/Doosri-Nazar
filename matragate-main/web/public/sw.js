/* MatraGate service worker: shows next-dose reminder pushes (REQ-16).
 * It does not cache pages or API answers, so a dose check never runs on stale data. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (_err) {
    data = { body: event.data ? event.data.text() : "" };
  }
  const title = data.title || "Next dose reminder";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || "A dose reminder is due. Open MatraGate: it checks the dose again before you log it.",
      tag: data.tag || "matragate-reminder",
      renotify: true,
      requireInteraction: true,
      icon: "/icon.svg",
      badge: "/icon.svg",
      data: { url: data.url || "/" },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      for (const win of windows) {
        if (new URL(win.url).origin === self.location.origin && "focus" in win) return win.focus();
      }
      return self.clients.openWindow(target);
    })
  );
});
