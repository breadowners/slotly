/** Hands a file to the browser's download. */
export function download(data: Uint8Array | string, name: string, type: string) {
 const blob = new Blob([typeof data === 'string' ? data : new Uint8Array(data)], { type });
 const url = URL.createObjectURL(blob);
 const a = document.createElement('a'); a.href = url; a.download = name; a.click();
 setTimeout(() => URL.revokeObjectURL(url), 1000);
}
