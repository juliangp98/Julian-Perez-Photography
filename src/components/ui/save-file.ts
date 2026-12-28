// A file made for whoever pressed: saved by its name, as a download is. Its
// address in the browser lasts a minute after it's done with, so the tab or the
// download that was given it has time to read it.

const KEPT_MS = 60_000;

export const releaseLater = (url: string) => setTimeout(() => URL.revokeObjectURL(url), KEPT_MS);

export function saveFile(file: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = name;
  link.click();
  releaseLater(link.href);
}
