const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:8787";

export const fetchStatus = async () => {
  const response = await fetch(`${API_BASE}/auth/status`, {
    credentials: "include",
  });
  if (!response.ok) {
    throw new Error("Status failed");
  }
  return response.json();
};

export const logout = async () => {
  const response = await fetch(`${API_BASE}/auth/logout`, {
    method: "POST",
    credentials: "include",
  });
  if (!response.ok) {
    throw new Error("Logout failed");
  }
  return response.json();
};

export const fetchOura = async (path, params = {}) => {
  const search = new URLSearchParams({ path, ...params }).toString();
  const response = await fetch(`${API_BASE}/api/oura?${search}`, {
    credentials: "include",
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(text || "Request failed");
  }
  return response.json();
};
