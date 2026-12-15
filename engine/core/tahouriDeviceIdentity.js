// Tahouri per-installation cryptographic identity (WebCrypto).
// Standalone groundwork; not yet integrated into activation or pairing routes.
(function () {
    "use strict";
    const DB_NAME = "TahouriDeviceIdentity";
    const DB_VERSION = 1;
    const STORE = "identity";
    const ID_KEY = "installation";

    function openDb() {
        return new Promise((resolve, reject) => {
            if (!window.indexedDB) return reject(new Error("ذخیره‌سازی امن هویت دستگاه در این مرورگر در دسترس نیست."));
            const request = indexedDB.open(DB_NAME, DB_VERSION);
            request.onupgradeneeded = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
            };
            request.onerror = () => reject(request.error || new Error("بازکردن مخزن هویت ناموفق بود."));
            request.onsuccess = () => resolve(request.result);
        });
    }

    function read(db) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, "readonly");
            const request = tx.objectStore(STORE).get(ID_KEY);
            request.onsuccess = () => resolve(request.result || null);
            request.onerror = () => reject(request.error || new Error("خواندن هویت ناموفق بود."));
        });
    }

    // Open only a database that already exists. Never create or upgrade it during recovery.
    async function openExistingDb() {
        if (!window.indexedDB || typeof indexedDB.databases !== "function") {
            throw new Error("بررسی امن پایگاه هویت موجود در این مرورگر پشتیبانی نمی‌شود.");
        }
        const databases = await indexedDB.databases();
        if (!databases.some(item => item && item.name === DB_NAME)) return null;
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME);
            request.onupgradeneeded = () => {
                request.transaction.abort();
                reject(new Error("پایگاه هویت موجود نیست؛ ساخت خودکار در بازیابی ممنوع است."));
            };
            request.onerror = () => reject(request.error || new Error("بازکردن پایگاه هویت موجود ناموفق بود."));
            request.onsuccess = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains(STORE)) {
                    db.close();
                    resolve(null);
                    return;
                }
                resolve(db);
            };
        });
    }

    async function getExisting() {
        const db = await openExistingDb();
        if (!db) return null;
        try {
            const identity = await read(db);
            if (!identity || !identity.privateKey || !identity.publicKey || !identity.installationId) return null;
            return { installationId: identity.installationId, publicKey: identity.publicKey };
        } finally { db.close(); }
    }

    function write(db, value) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, "readwrite");
            tx.objectStore(STORE).put(value, ID_KEY);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error("ذخیره هویت ناموفق بود."));
            tx.onabort = () => reject(tx.error || new Error("ذخیره هویت لغو شد."));
        });
    }

    function createInstallationId() {
        if (crypto.randomUUID) return "inst_" + crypto.randomUUID();
        const bytes = new Uint8Array(16);
        crypto.getRandomValues(bytes);
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
        return "inst_" + hex.slice(0,8) + "-" + hex.slice(8,12) + "-" + hex.slice(12,16) + "-" + hex.slice(16,20) + "-" + hex.slice(20);
    }

    function base64(bytes) {
        let binary = "";
        for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
        return btoa(binary);
    }

    async function getOrCreate() {
        if (!window.crypto || !crypto.subtle || !crypto.subtle.generateKey) {
            throw new Error("WebCrypto در این محیط پشتیبانی نمی‌شود؛ هویت دستگاه ساخته نشد.");
        }
        const db = await openDb();
        try {
            let identity = await read(db);
            if (identity && identity.privateKey && identity.publicKey && identity.installationId) {
                return { installationId: identity.installationId, publicKey: identity.publicKey };
            }
            // Temporary extractable keys allow public-key export; re-import private key as non-extractable.
            const temporaryPair = await crypto.subtle.generateKey(
                { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1,0,1]), hash: "SHA-256" },
                true,
                ["sign", "verify"]
            );
            const publicDer = await crypto.subtle.exportKey("spki", temporaryPair.publicKey);
            const privateDer = await crypto.subtle.exportKey("pkcs8", temporaryPair.privateKey);
            const privateKey = await crypto.subtle.importKey(
                "pkcs8", privateDer,
                { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
                false, ["sign"]
            );
            const installationId = createInstallationId();
            const identityValue = {
                installationId,
                privateKey,
                publicKey: "-----BEGIN PUBLIC KEY-----\n" + base64(publicDer).match(/.{1,64}/g).join("\n") + "\n-----END PUBLIC KEY-----",
                createdAt: new Date().toISOString()
            };
            await write(db, identityValue);
            return { installationId, publicKey: identityValue.publicKey };
        } finally { db.close(); }
    }

    async function sign(message) {
        const db = await openExistingDb();
        if (!db) throw new Error("هویت موجود این نصب پیدا نشد؛ کلید جدید در مسیر امضا ساخته نمی‌شود.");
        try {
            const identity = await read(db);
            if (!identity || !identity.privateKey || !identity.installationId) {
                throw new Error("کلید خصوصی هویت موجود پیدا نشد؛ بازیابی متوقف شد.");
            }
            const bytes = new TextEncoder().encode(String(message));
            const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", identity.privateKey, bytes);
            return { installationId: identity.installationId, signature: base64(signature) };
        } finally { db.close(); }
    }

    window.TahouriDeviceIdentity = Object.freeze({ getOrCreate, getExisting, sign });
})();
