// ══════════════════════════════════════════════════════
//  PlantCare Service Worker v2
//  - 오프라인 캐싱 (Cache First)
//  - 백그라운드 급수 알림
//    ① 앱 열려있을 때: 앱에서 직접 알림
//    ② 앱 닫혀있을 때: SW가 저장된 일정 확인 후 발송
// ══════════════════════════════════════════════════════

const CACHE_NAME = 'plantcare-v2';
const CACHE_ASSETS = [
  './plantcare.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

// ── 설치 ─────────────────────────────────────────────
self.addEventListener('install', e => {
  console.log('[SW] 설치');
  e.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(CACHE_ASSETS))
      .then(() => self.skipWaiting())
  );
});

// ── 활성화 ────────────────────────────────────────────
self.addEventListener('activate', e => {
  console.log('[SW] 활성화');
  e.waitUntil(
    Promise.all([
      // 이전 버전 캐시 삭제
      caches.keys().then(keys =>
        Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
      ),
      self.clients.claim()
    ])
  );
});

// ── 네트워크 요청 (Cache First → Network Fallback) ────
self.addEventListener('fetch', e => {
  // 외부 리소스(폰트 등)는 그냥 통과
  if (!e.request.url.startsWith(self.location.origin)) return;

  e.respondWith(
    caches.match(e.request).then(cached => {
      if (cached) return cached;
      return fetch(e.request).then(res => {
        // 성공한 응답은 캐시에 저장
        if (res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(e.request, clone));
        }
        return res;
      });
    }).catch(() => caches.match('./plantcare.html'))
  );
});

// ── 앱 → SW 메시지 처리 ──────────────────────────────
self.addEventListener('message', async e => {
  const data = e.data;
  if (!data?.type) return;

  switch (data.type) {

    // 알림 일정 저장 (IndexedDB에 영속화)
    case 'SCHEDULE_NOTIF':
      await saveSchedule(data.id, data.name, data.fireAt);
      // SW 내부에서도 타이머 시도 (열려있을 때 대비)
      scheduleTimer(data.id, data.name, data.fireAt);
      break;

    case 'CANCEL_NOTIF':
      await deleteSchedule(data.id);
      clearTimer(data.id);
      break;

    case 'CANCEL_ALL':
      await clearAllSchedules();
      timers.forEach((_, id) => clearTimer(id));
      break;

    // 앱 재시작 시 기존 일정 재등록 요청
    case 'SYNC_SCHEDULES':
      await syncSchedules();
      break;
  }
});

// ── SW 내부 타이머 (앱 열려있는 동안) ────────────────
const timers = new Map();

function scheduleTimer(id, name, fireAt) {
  clearTimer(id);
  const delay = fireAt - Date.now();
  if (delay <= 0) return;
  const tid = setTimeout(() => {
    sendPushNotification(name);
    deleteSchedule(id);
    timers.delete(id);
  }, delay);
  timers.set(id, tid);
}

function clearTimer(id) {
  if (timers.has(id)) {
    clearTimeout(timers.get(id));
    timers.delete(id);
  }
}

// ── IndexedDB 영속화 ──────────────────────────────────
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('plantcare-notifs', 1);
    req.onupgradeneeded = e => {
      e.target.result.createObjectStore('schedules', { keyPath: 'id' });
    };
    req.onsuccess = e => resolve(e.target.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveSchedule(id, name, fireAt) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction('schedules', 'readwrite');
    tx.objectStore('schedules').put({ id, name, fireAt });
    tx.oncomplete = res;
    tx.onerror = () => rej(tx.error);
  });
}

async function deleteSchedule(id) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction('schedules', 'readwrite');
    tx.objectStore('schedules').delete(id);
    tx.oncomplete = res;
    tx.onerror = () => rej(tx.error);
  });
}

async function clearAllSchedules() {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction('schedules', 'readwrite');
    tx.objectStore('schedules').clear();
    tx.oncomplete = res;
    tx.onerror = () => rej(tx.error);
  });
}

async function getAllSchedules() {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction('schedules', 'readonly');
    const req = tx.objectStore('schedules').getAll();
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

// ── 저장된 일정 확인 후 발송 (앱 재시작 / push sync) ──
async function syncSchedules() {
  const schedules = await getAllSchedules();
  const now = Date.now();
  for (const s of schedules) {
    if (s.fireAt <= now) {
      // 이미 지났으면 즉시 발송
      await sendPushNotification(s.name);
      await deleteSchedule(s.id);
    } else {
      // 아직 안 됐으면 타이머 재등록
      scheduleTimer(s.id, s.name, s.fireAt);
    }
  }
}

// ── Push 이벤트 (서버 push 대비) ──────────────────────
self.addEventListener('push', e => {
  const data = e.data?.json() || {};
  e.waitUntil(sendPushNotification(data.name || '식물'));
});

// ── Periodic Background Sync (지원하는 브라우저에서) ──
self.addEventListener('periodicsync', e => {
  if (e.tag === 'check-water-schedule') {
    e.waitUntil(syncSchedules());
  }
});

// ── 실제 알림 발송 ────────────────────────────────────
async function sendPushNotification(name) {
  const title = '🌿 PlantCare';
  const body = `${name}에 물을 줄 시간이에요! 💧`;

  return self.registration.showNotification(title, {
    body,
    icon: './icon-192.png',
    badge: './icon-192.png',
    tag: `water-${name}`,
    renotify: true,
    vibrate: [100, 50, 100, 50, 100],
    data: { name, url: './plantcare.html' },
    actions: [
      { action: 'open',    title: '앱 열기' },
      { action: 'dismiss', title: '나중에'  }
    ]
  });
}

// ── 알림 클릭 처리 ────────────────────────────────────
self.addEventListener('notificationclick', e => {
  e.notification.close();
  if (e.action === 'dismiss') return;

  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then(clients => {
        // 이미 열린 창 있으면 포커스
        const existing = clients.find(c => c.url.includes('plantcare'));
        if (existing) {
          existing.focus();
          existing.postMessage({ type: 'NAVIGATE', page: 'plants' });
          return;
        }
        // 없으면 새 창
        return self.clients.openWindow('./plantcare.html');
      })
  );
});

// ── SW 시작 시 기존 일정 복구 ─────────────────────────
syncSchedules().catch(console.warn);
