/** The world's name as a folder name accepted by Windows, macOS and Linux. Also used by the page. */
export function folderName(name: string): string {
  const clean = name.replace(/[<>:"/\\|?*\x00-\x1F]/g, " ").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "");
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(clean) ? `${clean}_` : clean;
}
