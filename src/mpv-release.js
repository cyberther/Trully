// Versiunea mpv folosită pentru „Acest calculator · sunet direct”. Nu vine cu installerul:
// Trully o descarcă la prima folosire, cu acordul utilizatorului, și verifică amprenta SHA-256.
// (scripts/fetch-mpv.js folosește aceleași date pentru copia de dezvoltare din vendor/mpv.)
const VERSION = '20261111-git-bcde6b93cc';
const URL = `https://github.com/shinchiro/mpv-winbuild-cmake/releases/download/20261111/mpv-x86_64-${VERSION}.7z`;
const SHA256 = 'f259b5fd4b5c395617c948a4fadcdf55bba1c5282fb7c13e88626b3f71072baf';
const SIZE = 34181485; // octeți, pentru mesajul „descarc ~34 MB”

const LICENSE = [
  'mpv media player, build ' + VERSION + ' (shinchiro/mpv-winbuild-cmake)',
  'Licensed under the GNU General Public License, version 2 or later (GPL-2.0-or-later).',
  'Full license text: https://www.gnu.org/licenses/old-licenses/gpl-2.0.html',
  'Source code: https://github.com/mpv-player/mpv and https://github.com/shinchiro/mpv-winbuild-cmake',
  '',
].join('\n');

// doar playerul și licențele; fără installerul de asocieri de fișiere și fără actualizatorul lui
const KEEP = /^(mpv\.exe|mpv\.com|.*\.dll|licen[cs]e.*|copying.*)$/i;

module.exports = { VERSION, URL, SHA256, SIZE, LICENSE, KEEP };
