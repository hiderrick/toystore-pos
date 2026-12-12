// Web: expo-secure-store has no web implementation, so fall back to localStorage.
// NOTE: localStorage is not encrypted — acceptable for local dev/evaluation only.
export async function getItemAsync(key: string): Promise<string | null> {
  return window.localStorage.getItem(key);
}
export async function setItemAsync(key: string, value: string): Promise<void> {
  window.localStorage.setItem(key, value);
}
export async function deleteItemAsync(key: string): Promise<void> {
  window.localStorage.removeItem(key);
}
