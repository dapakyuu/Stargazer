// Satu penyedia ditampilkan setiap kali, sesuai #penyedia di alamatnya.
const provider = document.querySelector("#provider");
const sections = [...document.querySelectorAll("section[data-id]")];
function show(id) {
  if (!sections.some((s) => s.dataset.id === id)) id = sections[0].dataset.id;
  provider.value = id;
  document.querySelector("#back").href = `options.html#${id}`;
  for (const s of sections) s.hidden = s.dataset.id !== id;
}
provider.addEventListener("change", () => show(provider.value));
window.addEventListener("hashchange", () => show(location.hash.slice(1)));
show(location.hash.slice(1));
