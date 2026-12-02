// Tahouri Device Key Store v1.0
// Non-extractable P-256 private keys persisted by IndexedDB.
(function () {
  "use strict";
  const DB_NAME = "TahouriDeviceKeys";
  const STORE = "keys";
  let dbPromise = null;
  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("ذخیره‌سازی کلید دستگاه در دسترس نیست."));
    });
    return dbPromise;
  }
  async function read(id) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }
  async function write(record) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("ذخیره کلید دستگاه انجام نشد."));
    });
  }
  async function remove(id) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  }
  async function getOrCreatePending() {
    const existing = await read("pending-activation");
    if (existing?.privateKey && existing?.publicJwk) return existing;
    if (!window.crypto?.subtle || !window.indexedDB) throw new Error("مرورگر امکان نگهداری امن کلید دستگاه را ندارد.");
    const pair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]
    );
    const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const record = { id: "pending-activation", privateKey: pair.privateKey, publicJwk, createdAt: new Date().toISOString() };
    await write(record);
    return record;
  }
  async function bindPending(licenseId, expectedKeyId) {
    const pending = await read("pending-activation");
    if (!pending?.privateKey || !pending?.publicJwk) throw new Error("کلید خصوصی دستگاه برای این فعال‌سازی پیدا نشد.");
    const canonical = JSON.stringify({ kty: "EC", crv: "P-256", x: pending.publicJwk.x, y: pending.publicJwk.y });
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
    const keyId = [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, "0")).join("");
    if (keyId !== expectedKeyId) throw new Error("کلید دستگاه با مجوز صادرشده مطابقت ندارد.");
    await write({ ...pending, id: String(licenseId), deviceKeyId: keyId, boundAt: new Date().toISOString() });
    await remove("pending-activation");
    return true;
  }
  async function getPrivateKey(licenseId) {
    const record = await read(String(licenseId || ""));
    return record?.privateKey || null;
  }
  window.TahouriDeviceKeyStore = Object.freeze({ getOrCreatePending, bindPending, getPrivateKey });
  console.log("Tahouri Device Key Store Ready");
})();