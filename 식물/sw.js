// ══════════════════════════════════════════════════════
//  PlantCare Service Worker
//  - 오프라인 캐싱
//  - 백그라운드 급수 알림 (앱 닫혀있어도 동작)
// ══════════════════════════════════════════════════════

const CACHE_NAME = 'plantcare-v1';
const ASSETS = ['./plantcare.html', './manifest.json'];

// 예약된 알림 저장소 (SW 내부 메모리)
const scheduledNotifs = new Map(); // id → { name, fireAt, timerId }

// ── 설치 ─────────────────────────────────────────────
self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

// ── 활성화 ────────────────────────────────────────────
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// ── 네트워크 요청 (캐시 우선) ─────────────────────────
self.addEventListener('fetch', e => {
  e.respondWith(
    caches.match(e.request).then(cached => cached || fetch(e.request))
  );
});

// ── 앱에서 오는 메시지 처리 ───────────────────────────
self.addEventListener('message', e => {
  const data = e.data;
  if (!data) return;

  if (data.type === 'SCHEDULE_NOTIF') {
    scheduleNotification(data.id, data.name, data.fireAt);
  }

  if (data.type === 'CANCEL_NOTIF') {
    cancelNotification(data.id);
  }

  if (data.type === 'CANCEL_ALL') {
    scheduledNotifs.forEach((v, k) => cancelNotification(k));
  }
});

// ── 알림 예약 ─────────────────────────────────────────
function scheduleNotification(id, name, fireAt) {
  // 기존 예약 취소
  cancelNotification(id);

  const delay = fireAt - Date.now();
  if (delay <= 0) {
    // 이미 지난 시간이면 즉시 발송
    sendNotification(name);
    return;
  }

  const timerId = setTimeout(() => {
    sendNotification(name);
    scheduledNotifs.delete(id);
  }, delay);

  scheduledNotifs.set(id, { name, fireAt, timerId });
  console.log(`[SW] 알림 예약: ${name} — ${new Date(fireAt).toLocaleString('ko-KR')}`);
}

function cancelNotification(id) {
  const entry = scheduledNotifs.get(id);
  if (entry) {
    clearTimeout(entry.timerId);
    scheduledNotifs.delete(id);
  }
}

// ── 실제 알림 발송 ────────────────────────────────────
function sendNotification(name) {
  const title = `🌿 PlantCare`;
  const body = `${name}에 물을 줄 시간이에요!`;

  self.registration.showNotification(title, {
    body,
    icon: './icon-192.png',
    badge: './icon-192.png',
    tag: `water-${name}`,
    renotify: true,
    vibrate: [100, 50, 100],
    data: { plant: name, url: './plantcare.html' },
    actions: [
      { action: 'open', title: '앱 열기' },
      { action: 'dismiss', title: '나중에' }
    ]
  });
}

// ── 알림 클릭 처리 ────────────────────────────────────
self.addEventListener('notificationclick', e => {
  e.notification.close();

  if (e.action === 'dismiss') return;

  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
      // 이미 열린 탭이 있으면 포커스
      for (const client of clients) {
        if (client.url.includes('plantcare') && 'focus' in client) {
          client.focus();
          client.postMessage({ type: 'NAVIGATE', page: 'plants' });
          return;
        }
      }
      // 없으면 새 탭 열기
      if (self.clients.openWindow) {
        return self.clients.openWindow('./plantcare.html');
      }
    })
  );
});
