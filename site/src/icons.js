// Small icons drawn for this demo, as SVG path markup on a 24 by 24 grid.
// The plane points north so the map can turn it to a heading.
export const ICON = {
  flight: '<path d="M12 2c.8 0 1.4 1 1.4 2.4V9l7.6 4.6v2l-7.6-2.2v4.4l2.4 1.8V21L12 20l-3.8 1v-1.4l2.4-1.8v-4.4L3 15.6v-2L10.6 9V4.4C10.600 3 11.200 2 12 2z"/>',
  car: '<path fill-rule="evenodd" d="M5 11l1.6-4.2A2 2 0 0 1 8.5 5.5h7a2 2 0 0 1 1.900 1.300L19 11a2.300 2.300 0 0 1 2 2.300V17h-2.200a2.300 2.300 0 0 1-4.600 0H9.800a2.300 2.300 0 0 1-4.600 0H3v-3.700A2.300 2.300 0 0 1 5 11zm2.300-.300h9.400l-1.100-3.100H8.400z"/>',
  train: '<path fill-rule="evenodd" d="M7 3h10a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3l1.500 3h-2.200l-1-2H8.700l-1 2H5.500L7 18a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3zm0 3v4h10V6zm1.500 7.500a1.300 1.300 0 1 0 0 2.600 1.300 1.300 0 0 0 0-2.600zm7 0a1.300 1.300 0 1 0 0 2.600 1.300 1.300 0 0 0 0-2.600z"/>',
  session: '<path d="M3 4h18v1.500h-1V15a1 1 0 0 1-1 1h-6.250v2.200l2.500 2.300-1 1.100-2.250-2.100-2.250 2.100-1-1.100 2.500-2.300V16H5a1 1 0 0 1-1-1V5.500H3z"/>',
  meal: '<path d="M7 2v7a2 2 0 0 0 1.500 1.940V22H10V10.940A2 2 0 0 0 11.500 9V2H10v6h-.75V2h-1.500v6H7zm8.500 0C14 2 13 4.500 13 8v5h2v9h1.500V2z"/>',
  reception: '<path d="M6 3h12l-1 7a5 5 0 0 1-4.250 4.940V20H16v1.500H8V20h3.250v-5.060A5 5 0 0 1 7 10z"/>',
};

export const iconSvg = (name, extra = '') => `<svg viewBox="0 0 24 24" aria-hidden="true"${extra}>${ICON[name] ?? ''}</svg>`;
