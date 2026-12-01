import axios from "axios";
import * as SecureStore from "expo-secure-store";

let onUnauthorizedCallback = null;

export function setOnUnauthorized(cb) {
  onUnauthorizedCallback = cb;
}

const api = axios.create({
  baseURL: process.env.EXPO_PUBLIC_API_URL || "https://solishare.onrender.com/api",
  timeout: 45000
});

api.interceptors.request.use(async (config) => {
  const token = await SecureStore.getItemAsync("solishare_token");
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const isAuthRoute =
      error.config?.url?.includes("/auth/login") ||
      error.config?.url?.includes("/auth/register");

    if (error.response?.status === 401 && !isAuthRoute) {
      await SecureStore.deleteItemAsync("solishare_token");
      if (onUnauthorizedCallback) onUnauthorizedCallback();
    }

    return Promise.reject(error);
  }
);

export default api;