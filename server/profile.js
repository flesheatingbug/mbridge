// Keeps searches off the disk. Chromium writes page addresses to several files (history, open
// tabs, usage data), so its whole profile lives in memory. Only the cookie file is kept.
import { existsSync, mkdirSync, renameSync, rmSync, statfsSync, symlinkSync } from "node:fs";
import { join } from "node:path";

const MIN_MEMORY = 256 * 1024 * 1024;

export const prepareProfile = (dataDir, memoryDir) => {
  rmSync(memoryDir, { recursive: true, force: true });
  const profile = join(memoryDir, "Default");
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  const { bavail, bsize } = statfsSync(memoryDir);
  if (bavail * bsize < MIN_MEMORY) throw new Error('Not enough shared memory. Add "shm_size: 1gb" to the mbridge service.');

  const cookieDir = join(dataDir, "cookies");
  const cookies = join(cookieDir, "Cookies");
  mkdirSync(cookieDir, { recursive: true, mode: 0o700 });
  // Versions before 0.2 kept the whole profile on disk. Take its cookies and delete the rest.
  const oldProfile = join(dataDir, "profile");
  const oldCookies = join(oldProfile, "Default", "Cookies");
  if (existsSync(oldCookies) && !existsSync(cookies)) renameSync(oldCookies, cookies);
  rmSync(oldProfile, { recursive: true, force: true });

  symlinkSync(cookies, join(profile, "Cookies"));
};
