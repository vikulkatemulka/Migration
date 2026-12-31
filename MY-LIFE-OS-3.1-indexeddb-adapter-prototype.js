/* MY LIFE OS 3.1 — isolated IndexedDB migration lab
 * Reads an explicitly selected backup object. Never reads or writes localStorage.
 * Uses a dedicated database name so it cannot collide with the production app.
 */
(function (root) {
  'use strict';
  const DB_NAME = 'my-life-os-31-migration-lab';
  const DB_VERSION = 2;
  const STORES = ['core', 'home', 'menu', 'meta'];

  function openDB() {
    return new Promise((resolve, reject) => {
      if (!root.indexedDB) return reject(new Error('IndexedDB недоступна в этом браузере.'));
      const req = root.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const name of STORES) {
          if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      req.onerror = () => reject(req.error || new Error('Не удалось открыть тестовую базу.'));
      req.onblocked = () => reject(new Error('Открыта другая вкладка лаборатории. Закрой её и повтори.'));
    });
  }
  function stable(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + stable(value[k])).join(',') + '}';
  }
  function checksum(value) {
    const s = stable(value); let h = 0x811c9dc5;
    for (let i=0;i<s.length;i++) { h ^= s.charCodeAt(i); h = Math.imul(h,0x01000193); }
    return ('00000000' + (h >>> 0).toString(16)).slice(-8);
  }
  function validateBackup(backup) {
    if (!backup || backup.format !== 'MY-LIFE-OS-BACKUP') throw new Error('Это не резервная копия MY LIFE OS.');
    if (!backup.stores || !['core','home','menu'].every(k => backup.stores[k] && typeof backup.stores[k] === 'object')) {
      throw new Error('В backup должны присутствовать все три раздела: core, home и menu.');
    }
    return {
      core: backup.stores.core,
      home: backup.stores.home,
      menu: backup.stores.menu
    };
  }
  async function migrateBackup(backup) {
    const source = validateBackup(backup);
    const sums = Object.fromEntries(Object.entries(source).map(([k,v]) => [k,checksum(v)]));
    const db = await openDB();
    try {
      const tx = db.transaction(['core','home','menu','meta'],'readwrite');
      const completed = new Promise((resolve,reject) => {
        tx.oncomplete=resolve; tx.onabort=()=>reject(tx.error || new Error('Транзакция прервана.'));
        tx.onerror=()=>reject(tx.error || new Error('Ошибка транзакции.'));
      });
      for (const name of ['core','home','menu']) tx.objectStore(name).put({id:'root',value:source[name]});
      tx.objectStore('meta').put({
        id:'migration-v1', database:DB_NAME, schemaVersion:DB_VERSION,
        importedAt:new Date().toISOString(), backupVersion:backup.backupVersion ?? null,
        appVersion:backup.appVersion ?? null, checksums:sums
      });
      await completed;

      const readTx = db.transaction(['core','home','menu','meta'],'readonly');
      const readDone = new Promise((resolve,reject) => {
        readTx.oncomplete=resolve; readTx.onabort=()=>reject(readTx.error || new Error('Проверка чтения прервана.'));
        readTx.onerror=()=>reject(readTx.error || new Error('Ошибка чтения.'));
      });
      const read = {};
      await Promise.all(['core','home','menu'].map(name => new Promise((resolve,reject) => {
        const req=readTx.objectStore(name).get('root');
        req.onsuccess=()=>{read[name]=req.result && req.result.value; resolve();};
        req.onerror=()=>reject(req.error);
      })));
      await readDone;
      const verification={};
      for (const name of ['core','home','menu']) {
        const actual=checksum(read[name]);
        verification[name]={source:sums[name],stored:actual,matches:actual===sums[name]};
        if (actual!==sums[name]) throw new Error('Контрольная сумма не совпала: '+name);
      }
      return {database:DB_NAME,verification,sourceFileNotModified:true,localStorageAccessed:false};
    } finally { db.close(); }
  }
  async function inspect() {
    const db=await openDB();
    try {
      const required=['core','home','menu','meta'];
      const missing=required.filter(name=>!db.objectStoreNames.contains(name));
      if(missing.length) throw new Error('В тестовой базе отсутствуют хранилища: '+missing.join(', '));
      const tx=db.transaction(required,'readonly');
      const done=new Promise((resolve,reject)=>{
        tx.oncomplete=resolve;
        tx.onabort=()=>reject(tx.error || new Error('Чтение тестовой базы прервано.'));
        tx.onerror=()=>reject(tx.error || new Error('Ошибка чтения тестовой базы.'));
      });
      const rows={};
      await Promise.all(['core','home','menu','meta'].map(name=>new Promise((resolve,reject)=>{
        const req=tx.objectStore(name).get(name==='meta'?'migration-v1':'root');
        req.onsuccess=()=>{rows[name]=req.result || null;resolve();};
        req.onerror=()=>reject(req.error || new Error('Не удалось прочитать раздел '+name+'.'));
      })));
      await done;
      if(!rows.meta) throw new Error('Метаданные импорта не найдены. Повтори перенос резервной копии.');
      const verification={};
      for(const name of ['core','home','menu']){
        if(!rows[name] || !Object.prototype.hasOwnProperty.call(rows[name],'value'))
          throw new Error('В тестовой базе нет данных раздела '+name+'.');
        const actual=checksum(rows[name].value);
        const source=rows.meta.checksums && rows.meta.checksums[name];
        verification[name]={matches:actual===source,checksum:actual};
        if(actual!==source) throw new Error('Контрольная сумма не совпала: '+name);
      }
      return {status:'OK',database:DB_NAME,schemaVersion:DB_VERSION,verification,
        importedAt:rows.meta.importedAt,backupVersion:rows.meta.backupVersion,
        sourceFileNotModified:true,localStorageAccessed:false};
    } finally {db.close();}
  }
  async function deleteLabDatabase() {
    return new Promise((resolve,reject)=>{
      const req=root.indexedDB.deleteDatabase(DB_NAME);
      req.onsuccess=()=>resolve({deleted:true,database:DB_NAME});
      req.onerror=()=>reject(req.error || new Error('Не удалось удалить тестовую базу.'));
      req.onblocked=()=>reject(new Error('Закрой все вкладки лаборатории и повтори удаление.'));
    });
  }
  root.MYLOStorageV1=Object.freeze({databaseName:DB_NAME,schemaVersion:DB_VERSION,migrateBackup,inspect,deleteLabDatabase,checksum});
})(window);
