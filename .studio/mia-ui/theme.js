// SPDX-License-Identifier: GPL-3.0-or-later
// Applies the remembered appearance before the first paint. A personal preference: kept in this browser only.
try {
  const theme = JSON.parse(localStorage.getItem('mia:theme'));
  document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark';
} catch { document.documentElement.dataset.theme = 'dark'; }
