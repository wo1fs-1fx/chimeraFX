/*
 * ChimeraFX built-in LUTs — camera log to Rec.709.
 *
 * For stills grabbed from log video: each entry decodes the camera's published log curve
 * and gamut (LS.camlog) and renders Rec.709 display color like the rest of the app
 * (18% grey -> display 0.46). Only formats whose maths the vendor published are here; a
 * format without published maths is left out rather than approximated, and no vendor
 * LUT file is bundled. Format names are trademarks of their owners and are used only to
 * say which footage an entry is for.
 *
 * Frame grabs are assumed to be exported with video levels expanded to full range (what
 * players and editors do by default); LS.camlog's `legalRange` flag handles the curves
 * whose formulas are written in code values. Put a camera LUT first in Subject.
 */
(function (LS) {
  'use strict';
  function camera(id, name, curve, gamut, what) {
    LS.lutLibrary.register({
      id: id, v: 1, name: name, category: 'Camera Log', kind: 'camera',
      description: 'For frame grabs of ' + what + ' footage: converts the log image to Rec.709 display color. Use it first in Subject.',
      camera: { curve: curve, gamut: gamut }
    });
  }
  camera('slog3-sgamut3cine-709', 'S-Log3 / S-Gamut3.Cine to Rec.709', 'slog3', 'sgamut3cine', 'S-Log3 / S-Gamut3.Cine');
  camera('slog3-sgamut3-709', 'S-Log3 / S-Gamut3 to Rec.709', 'slog3', 'sgamut3', 'S-Log3 / S-Gamut3');
  camera('logc3-awg3-709', 'LogC3 (EI 800) / AWG3 to Rec.709', 'logc3', 'awg3', 'LogC3 (EI 800) / ARRI Wide Gamut 3');
  camera('logc4-awg4-709', 'LogC4 / AWG4 to Rec.709', 'logc4', 'awg4', 'LogC4 / ARRI Wide Gamut 4');
  camera('vlog-vgamut-709', 'V-Log / V-Gamut to Rec.709', 'vlog', 'vgamut', 'V-Log / V-Gamut');
  camera('clog3-cinemagamut-709', 'Canon Log 3 / Cinema Gamut to Rec.709', 'clog3', 'cinemagamut', 'Canon Log 3 / Cinema Gamut');
  camera('applelog-709', 'Apple Log to Rec.709', 'applelog', 'rec2020', 'Apple Log (Rec.2020 primaries)');
  camera('bmdfilm5-709', 'Blackmagic Film Gen 5 to Rec.709', 'bmdfilm5', 'bmdwg5', 'Blackmagic Film Gen 5 / Wide Gamut Gen 5');
  camera('dlog-dgamut-709', 'D-Log / D-Gamut to Rec.709', 'dlog', 'dgamut', 'D-Log / D-Gamut');
  camera('flog2-fgamut-709', 'F-Log2 / F-Gamut to Rec.709', 'flog2', 'fgamut', 'F-Log2 / F-Gamut');
})(globalThis.ChimeraFX);
