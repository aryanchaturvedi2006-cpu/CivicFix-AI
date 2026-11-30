import axios from 'axios';

export const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api/v1',
});

api.interceptors.request.use((config) => {
  const accessToken = localStorage.getItem('civicfix_access');
  if (accessToken) config.headers.Authorization = `Bearer ${accessToken}`;
  return config;
});

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const original = error.config;
    if (error.response?.status === 401 && !original?._retry) {
      original._retry = true;
      const refreshToken = localStorage.getItem('civicfix_refresh');
      if (refreshToken) {
        try {
          const response = await api.post('/auth/refresh', { refreshToken });
          const tokens = response.data.data;
          localStorage.setItem('civicfix_access', tokens.accessToken);
          localStorage.setItem('civicfix_refresh', tokens.refreshToken);
          original.headers.Authorization = `Bearer ${tokens.accessToken}`;
          return api(original);
        } catch {
          localStorage.removeItem('civicfix_access');
          localStorage.removeItem('civicfix_refresh');
          localStorage.removeItem('civicfix_user');
          window.location.href = '/login';
        }
      }
    }
    return Promise.reject(error);
  }
);
