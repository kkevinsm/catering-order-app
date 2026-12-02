// Configure Backend API base URL.
// - When frontend runs standalone on port 3000, point to backend on port 4000.
// - When served together on the same origin (e.g. http://localhost:4000 or production), use ''.
window.MBG_CONFIG = {
  API_BASE: window.location.port === '3000' ? 'http://localhost:4000' : '',
};
