/** Saves `data` as a JSON file on this computer. Nothing leaves the device. */
export function download(name: string, data: unknown): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
  a.download = name;
  a.click();
  // Revoking synchronously can cancel the download before Chrome has read the blob.
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
