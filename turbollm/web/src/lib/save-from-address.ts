// Saving through a transfer address (MGGL-C-020, MGGL-W-002, downloads-safety DLSF-W-001): the address goes to the
// browser's download manager as a temporary link with a download attribute, so the file never passes through page
// memory and the page creates no object URL. The gallery and the auto-tune run log both save this way.

/** Hands `url` to the browser's download manager; the daemon's attachment name names the file. */
export function saveFromAddress(url: string): void {
  const link = document.createElement('a')
  link.setAttribute('href', url)
  link.setAttribute('download', '')
  document.body.appendChild(link)
  link.click()
  link.remove()
}
