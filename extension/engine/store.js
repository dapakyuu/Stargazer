// Halaman yang sudah pernah diproses, supaya membaca ulang tidak menghitung ulang (IndexedDB).
// Kunci = isi gambar (SHA-1) + pemroses, jadi tetap cocok walau alamat gambarnya berubah.
const MAX_PAGES = 400; // di luar halaman yang diedit: editan tidak pernah dibuang otomatis

const hasEdits = (page) => Object.keys(page.edits || {}).length > 0;

let opening = null;
function open() {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open("stargazer", 2);
    req.onupgradeneeded = ({ oldVersion }) => {
      const pages = oldVersion ? req.transaction.objectStore("pages") : req.result.createObjectStore("pages", { keyPath: "key" });
      if (!oldVersion) pages.createIndex("at", "at");
      // Hanya halaman yang punya tanda "edited" yang masuk indeks ini.
      pages.createIndex("edited", "edited");
      if (!oldVersion) return;
      pages.openCursor().onsuccess = ({ target: { result: c } }) => {
        if (!c) return;
        if (hasEdits(c.value)) c.update({ ...c.value, edited: 1 });
        c.continue();
      };
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return opening;
}

async function run(mode, fn) {
  const tx = (await open()).transaction("pages", mode);
  const req = fn(tx.objectStore("pages"));
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

export const get = (key) => run("readonly", (s) => s.get(key));
export const count = () => run("readonly", (s) => s.count());
export const clear = () => run("readwrite", (s) => s.clear());
export const editKeys = () => run("readonly", (s) => s.index("edited").getAllKeys());

export async function put({ edited, ...page }) {
  await run("readwrite", (s) => s.put({ ...page, ...(hasEdits(page) && { edited: 1 }), at: Date.now() }));
  const extra = (await count()) - (await editKeys()).length - MAX_PAGES;
  if (extra <= 0) return;
  await run("readwrite", (s) => {
    let left = extra; // buang yang paling lama tidak dibuka
    s.index("at").openCursor().onsuccess = ({ target: { result: c } }) => {
      if (!c || left <= 0) return;
      if (!c.value.edited) {
        c.delete();
        left--;
      }
      c.continue();
    };
  });
}
