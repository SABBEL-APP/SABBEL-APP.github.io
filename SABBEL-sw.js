const CACHE_NAME = "sabbel-v5-S338";
const GITHUB_STICKER_CACHE = "sabbel-github-stickers-v1";
const STATIC_GRAPHICS_CACHE = "sabbel-public-graphics-static-v1";
const SUPABASE_STORAGE_ORIGIN = "https://oxrgkupnfsfaebexozjx.supabase.co";
const STATIC_GRAPHICS_PATHS = [
  "/storage/v1/object/public/system/",
  "/storage/v1/object/public/sabbel-assets/"
];
const NAVIGATION_TIMEOUT_MS = 4000;
const BADGE_CACHE = "sabbel-badge-v1";
const BADGE_KEY = new URL(
  "__sabbel_badge_count__",
  self.registration.scope
).href;

self.addEventListener("message", event => {
  if (event.data?.type === "SABBEL_PUSH_HEALTH") {
    event.ports?.[0]?.postMessage({version:"S320",revision:"S338"});
  }
  if (event.data?.type === "SKIP_WAITING") event.waitUntil(self.skipWaiting());
});

async function sabbelReportPushTest(message, accepted, error) {
  if (message.notification_type !== "push_test" || typeof message.push_test_id !== "string") return;
  try {
    const windows = await self.clients.matchAll({type:"window",includeUncontrolled:true});
    for (const client of windows) {
      if (client.url.startsWith(self.registration.scope)) client.postMessage({
        type:"SABBEL_PUSH_TEST_RESULT",testId:message.push_test_id,accepted,
        ...(error ? {error:String(error?.message||error)} : {})
      });
    }
  } catch (error) {console.warn("Push-Test-Rückmeldung fehlgeschlagen",error);}
}

self.addEventListener("install", event => {
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();

    await Promise.all(
      keys
        .filter(key =>
          key.startsWith("sabbel-v") &&
          key !== CACHE_NAME &&
          key !== BADGE_CACHE
        )
        .map(key => caches.delete(key))
    );

    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;

  const request = event.request;
  const url = new URL(request.url);
  const sameOrigin = url.origin === self.location.origin;

  if (
    sameOrigin &&
    url.pathname.startsWith(
      new URL("stickers/", self.registration.scope).pathname
    ) &&
    /\.webp$/i.test(url.pathname)
  ) {
    event.respondWith((async () => {
      const cache = await caches.open(GITHUB_STICKER_CACHE);
      const cached = await cache.match(request);
      if (cached) return cached;

      const response = await fetch(request);
      if (response.ok) {
        event.waitUntil(
          cache.put(request, response.clone()).catch(() => {})
        );
      }
      return response;
    })());
    return;
  }

  const isStaticSupabaseGraphic =
    url.origin === SUPABASE_STORAGE_ORIGIN &&
    STATIC_GRAPHICS_PATHS.some(path =>
      url.pathname.startsWith(path)
    ) &&
    /\.(png|webp|jpe?g|gif|svg)$/i.test(url.pathname);

  /*
   * Feste SABBEL-Grafiken aus Supabase werden nur
   * bei tatsächlichem Bedarf geladen.
   * Danach kommen sie aus einem lokalen Cache.
   * Chat-Uploads/Anhänge/Sprachnachrichten
   * sind bewusst ausgeschlossen.
   */
  if (isStaticSupabaseGraphic) {
    event.respondWith((async () => {
      const cache = await caches.open(STATIC_GRAPHICS_CACHE);
      const cached = await cache.match(request);
      if (cached) return cached;

      const response = await fetch(request, {
        cache: "no-store"
      });

      if (
        response &&
        (response.ok || response.type === "opaque")
      ) {
        event.waitUntil(
          cache.put(request, response.clone()).catch(() => {})
        );
      }
      return response;
    })());
    return;
  }

  const networkPromise = fetch(request, {
    cache: "no-store"
  });

  if (sameOrigin) {
    event.waitUntil(
      networkPromise
        .then(async response => {
          if (!response || !response.ok) return;

          const cache = await caches.open(CACHE_NAME);
          await cache.put(request, response.clone());
        })
        .catch(() => {})
    );
  }

  const networkResponse =
    networkPromise.then(response => response);

  const fallbackFromCache = async error => {
    const cached = await caches.match(
      request,
      request.mode === "navigate"
        ? { ignoreSearch: true }
        : undefined
    );

    if (cached) return cached;
    throw error;
  };

  if (request.mode === "navigate") {
    const cachedAfterTimeout = new Promise(resolve => {
      setTimeout(async () => {
        try {
          resolve(
            await caches.match(
              request,
              { ignoreSearch: true }
            )
          );
        } catch (error) {
          resolve(null);
        }
      }, NAVIGATION_TIMEOUT_MS);
    });

    event.respondWith(
      Promise.race([
        networkResponse,
        cachedAfterTimeout
      ])
        .then(response =>
          response || networkResponse
        )
        .catch(fallbackFromCache)
    );

    return;
  }

  event.respondWith(
    networkResponse.catch(fallbackFromCache)
  );
});


/* =====================================================
   BADGE
===================================================== */

async function getBadgeCount() {
  try {
    const cache =
      await caches.open(BADGE_CACHE);

    const response =
      await cache.match(BADGE_KEY);

    if (!response) return 0;

    const value =
      Number(await response.text());

    return (
      Number.isFinite(value) &&
      value >= 0
    )
      ? value
      : 0;

  } catch (error) {
    return 0;
  }
}

async function setBadgeCount(count) {
  const safeCount =
    Math.max(0, Number(count) || 0);

  try {
    const cache =
      await caches.open(BADGE_CACHE);

    await cache.put(
      BADGE_KEY,
      new Response(
        String(safeCount),
        {
          headers: {
            "Content-Type": "text/plain"
          }
        }
      )
    );
  } catch (error) {}

  try {
    if (
      safeCount > 0 &&
      self.registration.setAppBadge
    ) {
      await self.registration
        .setAppBadge(safeCount);

    } else if (
      safeCount === 0 &&
      self.registration.clearAppBadge
    ) {
      await self.registration
        .clearAppBadge();
    }
  } catch (error) {}

  return safeCount;
}


/* =====================================================
   PUSH
===================================================== */

/* Load only the selected notification graphic. Never scan or preload packs. */
async function sabbelNotificationGraphic(source, maxSize) {
  try {
    const url = new URL(source, self.registration.scope);
    if (url.protocol === "data:" && url.href.startsWith("data:image/")) return source;
    if (url.protocol !== "https:") return source;
    const cache = await caches.open("sabbel-notification-graphics-S102");
    const key = new Request(url.href);
    let response = await cache.match(key);
    if (!response) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        response = await fetch(key, {signal: controller.signal, cache: "reload"});
        if (!response.ok || !response.headers.get("content-type")?.toLowerCase().startsWith("image/")) {
          throw new Error("Notification graphic is unavailable");
        }
        // Only cache permanent public graphics, never signed photo/attachment URLs.
        if (url.origin === self.location.origin && !url.search) {
          await cache.put(key, response.clone());
        }
      } finally { clearTimeout(timer); }
    }
    let blob = await response.blob();
    if (typeof OffscreenCanvas !== "undefined" && typeof createImageBitmap === "function") {
      const bitmap = await createImageBitmap(blob);
      try {
        const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height));
        const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
        canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        blob = await canvas.convertToBlob({type: "image/png"});
      } finally { bitmap.close(); }
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    return "data:" + (blob.type || "image/png") + ";base64," + btoa(binary);
  } catch (error) {
    console.warn("SABBEL notification graphic: using URL fallback", error);
    return source;
  }
}

self.addEventListener("push", event => {
  event.waitUntil((async () => {
    let message = {};

    try {
      if (event.data) {
        message = event.data.json();
      }
    } catch (error) {}

    if (
      !message ||
      typeof message !== "object"
    ) {
      message = {};
    }

    const scope = self.registration.scope;
    let target = new URL("./", scope);

    try {
      const candidate = new URL(
        message.url || "./",
        scope
      );

      if (
        candidate.origin === self.location.origin &&
        candidate.href.startsWith(scope)
      ) {
        target = candidate;
      }
    } catch (error) {}

    /* ABSENDERNAME */

    const sender =
      (
        typeof message.sender_name === "string" &&
        message.sender_name.trim()
      ) ||
      (
        typeof message.sender === "string" &&
        message.sender.trim()
      ) ||
      (
        typeof message.name === "string" &&
        message.name.trim()
      ) ||
      "Jemand";

    /* NACHRICHTENTYPEN */

    const notificationType =
      String(
        message.notification_type || ""
      ).toLowerCase();

    const voiceText =
      String(
        message.message ||
        message.body ||
        ""
      ).trim();

    const isVoice =
      notificationType === "voice" ||

      String(
        message.file_type || ""
      )
        .toLowerCase()
        .startsWith("audio/") ||

      /^(?:Datei:\s*)?Sprachnachricht(?:\.webm)?$/i
        .test(voiceText);

    const isAccountWarning =
      notificationType === "account_warning" ||
      notificationType === "auto_logout_warning";

    const isSticker =
      notificationType === "sticker";

    const isTime =
      notificationType === "flag";

    const isAmount =
      notificationType === "amount";

    const isPhoto =
      notificationType === "photo";

    const isFile =
      notificationType === "file";

    /*
     * Optionales Motiv für Sticker, Zeit,
     * Betrag oder Foto.
     */
    let notificationImage = "";

    if (
      typeof message.image === "string" &&
      message.image.trim()
    ) {
      try {
        notificationImage = new URL(
          message.image.trim(),
          scope
        ).href;
      } catch (error) {}
    }

    /* Freundschaftsanfrage */

    const isFriendRequest =
      notificationType === "friend_request" ||
      notificationType === "friendship_request" ||
      notificationType === "friendship-request" ||
      notificationType === "friend_request_received";

    /* TEXT DER PUSH */

    const body =
      notificationType === "auto_logout_warning"
        ? "Du bist seit 3 Stunden inaktiv. Öffne SABBEL kurz und warte auf eine Verbindung, um den 3-Stunden-Timer zurückzusetzen. Ansonsten wirst du in 5 Min. automatisch abgemeldet. Nachrichten erhälst du natürlich weiterhin!"
        : isAccountWarning
        ? (
            (
              typeof message.message === "string" &&
              message.message.trim()
            ) ||
            (
              typeof message.body === "string" &&
              message.body.trim()
            ) ||
            "Du warst seit mehr als 30 Tagen nicht mehr online."
          )

        : isFriendRequest
          ? ""

          : isVoice
            ? "𝙎𝙋𝙍𝘼𝘾𝙃𝙉𝘼𝘾𝙃𝙍𝙄𝘾𝙃𝙏"

            : isSticker
              ? "𝙎𝙏𝙄𝘾𝙆𝙀𝙍"

              : isTime
                ? "𝙕𝙀𝙄𝙏"

                : isAmount
                  ? "𝘽𝙀𝙏𝙍𝘼𝙂"

                  : isPhoto
                    ? "𝙁𝙊𝙏𝙊"

                    : isFile
                      ? "𝘿𝘼𝙏𝙀𝙄"

                      : (
                          (
                            typeof message.message === "string" &&
                            message.message.trim()
                          ) ||
                          (
                            typeof message.body === "string" &&
                            message.body.trim()
                          ) ||
                          "Du hast eine neue Privatnachricht."
                        );

    /* PUSH-ICON */

    const notificationIcon =
      isAccountWarning
        ? "warnzeichen-512-transparent.png"

        : isFriendRequest
          ? "freundschaftsanfrage-512.png"

          : isVoice
            ? "megafon-512.png"

          : isSticker
            ? "sticker-192.png"

          : isTime
            ? "zeit-192.png"

          : isAmount
            ? "betrag-192.png"

          : isPhoto
            ? "foto-192.png"

          : isFile
            ? "datei-192.png"

                      : "brief-512.png";

    const resolvedNotificationIcon = new URL(notificationIcon, scope).href;

    /* EINDEUTIGE ID */

    const uniqueId =
      message.id != null
        ? String(message.id)
        : (
            self.crypto?.randomUUID?.() ||
            (
              Date.now() +
              "-" +
              Math.random()
                .toString(36)
                .slice(2)
            )
          );

    /* BADGE ERHÖHEN */

    // Das Badge darf die eigentliche Benachrichtigung nicht blockieren.

    /* TITEL */

    const notificationTitle =
      notificationType === "push_test" ? "SABBEL Push-Test" : isAccountWarning
        ? (
            notificationType === "auto_logout_warning"
              ? "AUTO-LOGOUT!"
              : "Dein Account wird gelöscht!"
          )

        : isFriendRequest
          ? "Freundschaftsanfrage von " +
            sender +
            "!"

          : sender +
            " hat dich angesabbelt:";

    /* PUSH ANZEIGEN */

    const tag = isAccountWarning
      ? "sabbel-account-warning"
      : isFriendRequest
        ? "sabbel-friend-request-" + uniqueId
        : "sabbel-private-" + uniqueId;
    const options = {body, tag, renotify:true, data:{url:target.href}};

    // Display first. Slow image downloads must never hold back the alert.
    try {
      await self.registration.showNotification(notificationTitle, options);
    } catch (error) {
      await sabbelReportPushTest(message, false, error);
      throw error;
    }
    await sabbelReportPushTest(message, true);

    const imageSource = notificationImage ||
      (isFile ? new URL("dateiordner-512.png", scope).href :
       isVoice ? new URL("megafon-192.png", scope).href : "");
    let graphicsTimer;
    try {
      const graphics = await Promise.race([
        Promise.all([
          sabbelNotificationGraphic(resolvedNotificationIcon, 192),
          sabbelNotificationGraphic(new URL("badge-192.png", scope).href, 96),
          imageSource ? sabbelNotificationGraphic(imageSource, 1024) : ""
        ]),
        new Promise(resolve => {
          graphicsTimer = setTimeout(() => resolve(null), 3000);
        })
      ]);
      if (graphics) {
        const [icon, badge, image] = graphics;
        const decoded = {};
        if (icon.startsWith("data:image/")) decoded.icon = icon;
        if (badge.startsWith("data:image/")) decoded.badge = badge;
        if (image.startsWith("data:image/")) decoded.image = image;
        // A dismissed or opened alert must not reappear after loading.
        const existing = await self.registration.getNotifications({tag});
        if (existing.length && Object.keys(decoded).length) {
          await self.registration.showNotification(notificationTitle, {
            ...options, ...decoded, renotify:false, silent:true
          });
        }
      }
    } catch (error) {
      console.warn("Push-Grafik konnte nicht ergänzt werden:", error);
    } finally {
      clearTimeout(graphicsTimer);
    }
    if (notificationType !== "push_test") {
      const count = await getBadgeCount();
      await setBadgeCount(count + 1);
    }
  })());
});


/* =====================================================
   KLICK AUF PUSH
===================================================== */

self.addEventListener(
  "notificationclick",
  event => {
    event.notification.close();

    event.waitUntil((async () => {
      const url =
        event.notification.data?.url ||
        self.registration.scope;

      const windows =
        await self.clients.matchAll({
          type: "window",
          includeUncontrolled: true
        });

      const existing =
        windows.find(client =>
          client.url.startsWith(
            self.registration.scope
          )
        );

      if (existing) {
        if (existing.navigate) {
          await existing.navigate(url);
        }

        return existing.focus();
      }

      return self.clients.openWindow(url);
    })());
  }
);


