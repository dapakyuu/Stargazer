// Membuat paket Firefox dari extension/: kodenya sama, hanya manifest.json yang disesuaikan.
// Pemakaian: node firefox.mjs [folder tujuan]   (bawaan: dist/firefox)
// Di sebelahnya dibuat <folder tujuan>-updates.json, yang dibaca Firefox untuk mengetahui versi terbaru.
import fs from "node:fs";
import path from "node:path";

const from = path.join(import.meta.dirname, "extension");
const to = process.argv[2] || path.join(import.meta.dirname, "dist", "firefox");

const RELEASES = "https://github.com/dapakyuu/Stargazer/releases";

const {
  options_page, minimum_chrome_version, cross_origin_embedder_policy, cross_origin_opener_policy, // tidak dikenal Firefox
  ...manifest
} = JSON.parse(fs.readFileSync(path.join(from, "manifest.json"), "utf8"));

manifest.permissions = manifest.permissions.filter((p) => p !== "offscreen");
manifest.background = { scripts: [manifest.background.service_worker], type: "module" };
manifest.options_ui = { page: options_page, open_in_tab: true };
manifest.browser_specific_settings = {
  gecko: {
    id: "stargazer@dapakyuu.github.io", // jangan diubah: pengaturan pengguna dan penghubung terikat pada ID ini
    strict_min_version: "140.0",
    update_url: `${RELEASES}/latest/download/firefox-updates.json`,
    data_collection_permissions: { required: ["websiteContent"] }, // teks halaman dikirim ke penerjemah pilihan
  },
};

fs.cpSync(from, to, { recursive: true });
fs.writeFileSync(path.join(to, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

const { id, strict_min_version } = manifest.browser_specific_settings.gecko;
const { version } = manifest;
const update = { version, update_link: `${RELEASES}/download/v${version}/Stargazer-Firefox-${version}.xpi`, applications: { gecko: { strict_min_version } } };
fs.writeFileSync(`${to}-updates.json`, JSON.stringify({ addons: { [id]: { updates: [update] } } }, null, 2) + "\n");
