/* MY LIFE OS 3.1 — isolated IndexedDB migration lab v5.1.
 * Reads the already-tested v4 lab database. Does not access localStorage and does not modify stored records.
 */
(function (root) {
  'use strict';
  const DB_NAME = 'my-life-os-31-migration-lab-v4';
  const DB_VERSION = 1;
  const STORES = ['core', 'home', 'menu', 'meta'];

  function openDB() {
    return new Promise((resolve, reject) => {
      if (!root.indexedDB) return reject(new Error('IndexedDB недоступна в этом браузере.'));
      let settled = false;
      const fail = (message) => { if (!settled) { settled = true; reject(new Error(message)); } };
      // Abort the implicit creation transaction if this database does not already exist.
      // This prevents an export attempt from silently creating an empty database.
      const req = root.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        try { if (req.transaction) req.transaction.abort(); } catch (_) {}
        try { db.close(); } catch (_) {}
        fail('Тестовая база v4 не найдена в этом браузере/источнике. Открой сначала лабораторию v4 на том же адресе GitHub Pages и проверь её кнопкой «Прочитать тестовую базу». Новая пустая база не создавалась.');
      };
      req.onsuccess = () => {
        const db = req.result;
        const missing = STORES.filter(name => !db.objectStoreNames.contains(name));
        if (missing.length) {
          db.close();
          fail('В найденной базе отсутствуют хранилища: ' + missing.join(', ') + '. База не изменена. Проверь, что v4 и v5 открыты в одном браузере и на одном домене.');
          return;
        }
        if (!settled) { settled = true; db.onversionchange = () => db.close(); resolve(db); }
        else db.close();
      };
      req.onerror = () => fail(req.error && req.error.name === 'AbortError'
        ? 'База не открыта: создание новой пустой базы отменено. Открой v4 на том же домене и проверь её.'
        : (req.error ? req.error.message : 'Не удалось открыть тестовую базу.'));
      req.onblocked = () => fail('Открыта другая вкладка лаборатории. Закрой её и повтори.');
    });
  }
  function canonical(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(v => canonical(v) ?? 'null').join(',') + ']';
    return '{' + Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  }
  function checksum(value) {
    const s = canonical(value); let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(16).padStart(8, '0');
  }
  function backupChecksum(value) {
    const s = JSON.stringify(value); let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(16).padStart(8, '0');
  }
  function readAll(db) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORES, 'readonly'); const rows = {};
      tx.oncomplete = () => resolve(rows);
      tx.onabort = () => reject(tx.error || new Error('Чтение прервано.'));
      tx.onerror = () => reject(tx.error || new Error('Ошибка чтения.'));
      for (const name of STORES) {
        const req = tx.objectStore(name).get(name === 'meta' ? 'migration-v4' : 'root');
        req.onsuccess = () => { rows[name] = req.result || null; };
        req.onerror = () => reject(req.error || new Error('Не удалось прочитать ' + name));
      }
    });
  }
  async function inspect() {
    const db = await openDB();
    try {
      const rows = await readAll(db); const verification = {};
      for (const name of ['core', 'home', 'menu']) {
        const value = rows[name] && rows[name].value;
        const expected = rows.meta && rows.meta.checksums && rows.meta.checksums[name];
        const actual = value === undefined ? null : checksum(value);
        verification[name] = { present: value !== undefined, expected: expected || null, actual, matches: !!expected && actual === expected };
      }
      return { database: DB_NAME, schemaVersion: DB_VERSION, verification, meta: rows.meta };
    } finally { db.close(); }
  }
  async function exportBackup() {
    const db = await openDB();
    try {
      const rows = await readAll(db);
      if (!rows.meta || !rows.meta.checksums) throw new Error('В тестовой базе нет метаданных миграции. Сначала выполните миграцию v4.');
      const stores = {};
      for (const name of ['core', 'home', 'menu']) {
        if (!rows[name] || rows[name].value === undefined) throw new Error('В тестовой базе отсутствует раздел ' + name + '.');
        stores[name] = rows[name].value;
        const actual = checksum(stores[name]);
        if (actual !== rows.meta.checksums[name]) throw new Error('Контрольная сумма раздела ' + name + ' не совпадает. Экспорт остановлен.');
      }
      const backup = {
        format: 'MY-LIFE-OS-BACKUP',
        backupVersion: 4,
        appVersion: rows.meta.appVersion || '10.2-tp3',
        exportedAt: new Date().toISOString(),
        stores,
        integrity: {
          complete: true,
          algorithm: 'fnv1a32-json-v1',
          sections: ['core', 'home', 'menu'],
          checksum: backupChecksum(stores)
        }
      };
      return { backup, report: {
        status: 'OK', database: DB_NAME,
        sections: Object.fromEntries(['core', 'home', 'menu'].map(k => [k, { checksum: checksum(stores[k]), matchesStored: checksum(stores[k]) === rows.meta.checksums[k] }])),
        backupChecksum: backup.integrity.checksum,
        sourceDatabaseModified: false,
        localStorageAccessed: false
      }};
    } finally { db.close(); }
  }
  async function verifyExport(backup) {
    if (!backup || backup.format !== 'MY-LIFE-OS-BACKUP' || !backup.stores) throw new Error('Файл не является резервной копией MY LIFE OS.');
    if (!backup.integrity || backup.integrity.complete !== true || backup.integrity.algorithm !== 'fnv1a32-json-v1') throw new Error('В экспортированном файле отсутствует корректная отметка целостности.');
    if (backupChecksum(backup.stores) !== backup.integrity.checksum) throw new Error('Контрольная сумма самого экспортированного JSON не совпадает.');
    const db = await openDB();
    try {
      const rows = await readAll(db); const verification = {};
      for (const name of ['core', 'home', 'menu']) {
        const exported = backup.stores[name];
        const stored = rows[name] && rows[name].value;
        const exportSum = checksum(exported);
        const storedSum = stored === undefined ? null : checksum(stored);
        verification[name] = { presentInExport: exported !== undefined, exportChecksum: exportSum, storedChecksum: storedSum, matches: exported !== undefined && storedSum === exportSum };
      }
      const allMatch = Object.values(verification).every(v => v.matches);
      return { status: allMatch ? 'OK' : 'MISMATCH', verification, exportIntegrity: 'OK', sourceDatabaseModified: false, localStorageAccessed: false };
    } finally { db.close(); }
  }
  function downloadBackup(backup) {
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'my-life-os-export-from-indexeddb-v5.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    return { downloaded: true, filename: a.download, bytes: blob.size };
  }
  root.MYLOStorageV5 = Object.freeze({ databaseName: DB_NAME, schemaVersion: DB_VERSION, inspect, exportBackup, verifyExport, downloadBackup });
})(window);
