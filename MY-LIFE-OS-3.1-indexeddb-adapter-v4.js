/* MY LIFE OS 3.1 — isolated IndexedDB migration lab, verification v3. */
(function (root) {
  'use strict';
  const DB_NAME = 'my-life-os-31-migration-lab-v4';
  const DB_VERSION = 1;
  const STORES = ['core', 'home', 'menu', 'meta'];
  function openDB() {
    return new Promise((resolve, reject) => {
      if (!root.indexedDB) return reject(new Error('IndexedDB недоступна в этом браузере.'));
      const req = root.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const name of STORES) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
      };
      req.onsuccess = () => {
        const db = req.result;
        const missing = STORES.filter(name => !db.objectStoreNames.contains(name));
        if (missing.length) { db.close(); reject(new Error('Схема тестовой базы неполная: ' + missing.join(', '))); return; }
        db.onversionchange = () => db.close(); resolve(db);
      };
      req.onerror = () => reject(req.error || new Error('Не удалось открыть тестовую базу.'));
      req.onblocked = () => reject(new Error('Открыта другая вкладка лаборатории. Закрой её и повтори.'));
    });
  }
  // Canonical JSON removes dependence on object-property enumeration order after IndexedDB structured cloning.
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
  function validateBackup(backup) {
    if (!backup || backup.format !== 'MY-LIFE-OS-BACKUP') throw new Error('Это не резервная копия MY LIFE OS.');
    if (!backup.stores || !['core','home','menu'].every(k => backup.stores[k] && typeof backup.stores[k] === 'object' && !Array.isArray(backup.stores[k]))) throw new Error('В backup должны присутствовать все три раздела: core, home и menu.');
    if (backup.backupVersion >= 4) {
      const i = backup.integrity;
      if (!i || i.complete !== true || i.algorithm !== 'fnv1a32-json-v1' || !Array.isArray(i.sections) || !['core','home','menu'].every(k => i.sections.includes(k))) throw new Error('В полной копии отсутствует корректная отметка целостности.');
      if (backupChecksum(backup.stores) !== i.checksum) throw new Error('Контрольная сумма исходного backup не совпадает. Импорт остановлен.');
    }
    return { core: backup.stores.core, home: backup.stores.home, menu: backup.stores.menu };
  }
  async function migrateBackup(backup) {
    const source = validateBackup(backup);
    const sums = Object.fromEntries(Object.entries(source).map(([k,v]) => [k, checksum(v)]));
    const db = await openDB();
    try {
      const tx = db.transaction(STORES, 'readwrite');
      const completed = new Promise((resolve,reject) => { tx.oncomplete=resolve; tx.onabort=()=>reject(tx.error || new Error('Транзакция прервана.')); tx.onerror=()=>reject(tx.error || new Error('Ошибка транзакции.')); });
      for (const name of ['core','home','menu']) tx.objectStore(name).put({id:'root',value:source[name]});
      tx.objectStore('meta').put({id:'migration-v4',database:DB_NAME,schemaVersion:DB_VERSION,importedAt:new Date().toISOString(),backupVersion:backup.backupVersion ?? null,appVersion:backup.appVersion ?? null,checksums:sums,checksumMethod:'canonical-json-v1'});
      await completed;
      const stored = await readAll(db);
      const verification = {};
      for (const name of ['core','home','menu']) {
        const actual = checksum(stored[name] && stored[name].value);
        verification[name] = {source:sums[name],stored:actual,matches:actual===sums[name]};
        if (actual !== sums[name]) throw new Error('Данные после чтения отличаются от исходных: ' + name);
      }
      return {status:'OK',database:DB_NAME,schemaVersion:DB_VERSION,verification,sourceFileNotModified:true,localStorageAccessed:false};
    } finally { db.close(); }
  }
  function readAll(db) {
    return new Promise((resolve,reject) => {
      const tx = db.transaction(STORES,'readonly'); const rows = {};
      tx.oncomplete=()=>resolve(rows); tx.onabort=()=>reject(tx.error || new Error('Чтение прервано.')); tx.onerror=()=>reject(tx.error || new Error('Ошибка чтения.'));
      for (const name of STORES) {
        const req=tx.objectStore(name).get(name==='meta'?'migration-v4':'root');
        req.onsuccess=()=>{rows[name]=req.result || null;}; req.onerror=()=>reject(req.error || new Error('Не удалось прочитать '+name));
      }
    });
  }
  async function inspect() {
    const db=await openDB();
    try {
      const rows=await readAll(db); const verification={};
      for (const name of ['core','home','menu']) {
        const value=rows[name] && rows[name].value; const expected=rows.meta && rows.meta.checksums && rows.meta.checksums[name];
        const actual=value===undefined?null:checksum(value);
        verification[name]={present:value!==undefined,expected:expected||null,actual,matches:!!expected && actual===expected};
      }
      return {database:DB_NAME,schemaVersion:DB_VERSION,verification,meta:rows.meta};
    } finally { db.close(); }
  }
  function deleteLabDatabase() {
    return new Promise((resolve,reject)=>{
      const req=root.indexedDB.deleteDatabase(DB_NAME);
      req.onsuccess=()=>resolve({deleted:true,database:DB_NAME});
      req.onerror=()=>reject(req.error || new Error('Не удалось удалить тестовую базу.'));
      req.onblocked=()=>reject(new Error('Закрой все вкладки лаборатории и повтори удаление.'));
    });
  }
  root.MYLOStorageV2=Object.freeze({databaseName:DB_NAME,schemaVersion:DB_VERSION,migrateBackup,inspect,deleteLabDatabase,checksum});
})(window);
