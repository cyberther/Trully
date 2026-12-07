// Versiunea mpv folosită pentru „Acest calculator · sunet direct”. Nu vine cu installerul:
// Trully o descarcă la prima folosire, cu acordul utilizatorului, și verifică amprenta SHA-256.
// (scripts/fetch-mpv.js folosește aceleași date pentru copia de dezvoltare din vendor/mpv.)
//
// Arhiva e build-ul shinchiro/mpv-winbuild-cmake, neschimbat, pusă într-un Release al repo-ului Trully (public).
// shinchiro păstrează doar cele mai noi ~30 de build-uri, deci o adresă de acolo dispare după vreo două luni,
// iar sunetul direct nu s-ar mai putea descărca. Pentru o versiune nouă: descarcă arhiva de la shinchiro,
// pune-o într-un Release nou al repo-ului Trully, tagul mpv-<VERSION>, pre-release, nu „Latest”
// (tagurile mpv-* nu pornesc build-ul), apoi schimbă aici VERSION, SHA256 și SIZE.
const VERSION = '20261111-git-bcde6b93cc';
const URL = `https://github.com/cyberther/Trully/releases/download/mpv-${VERSION}/mpv-x86_64-${VERSION}.7z`;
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
