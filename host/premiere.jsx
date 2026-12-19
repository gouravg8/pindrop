// ExtendScript (ES3) running inside Premiere Pro. Called from the panel via evalScript.
// Every function returns a string: "OK|..." or "ERR|message".

var PDL = PDL || {};

PDL.ping = function () {
  return 'OK|' + app.version;
};

PDL._norm = function (p) {
  return String(p).replace(/\\/g, '/').toLowerCase();
};

PDL._findByPath = function (folder, mediaPath) {
  var want = PDL._norm(mediaPath);
  for (var i = 0; i < folder.children.numItems; i++) {
    var item = folder.children[i];
    if (item.type === ProjectItemType.BIN) {
      var found = PDL._findByPath(item, mediaPath);
      if (found) return found;
    } else if (item.type === ProjectItemType.CLIP || item.type === ProjectItemType.FILE) {
      var mp = '';
      try { mp = item.getMediaPath(); } catch (e) {}
      if (mp && PDL._norm(mp) === want) return item;
    }
  }
  return null;
};

PDL._bin = function (name) {
  var root = app.project.rootItem;
  for (var i = 0; i < root.children.numItems; i++) {
    var c = root.children[i];
    if (c.type === ProjectItemType.BIN && c.name === name) return c;
  }
  var created = root.createBin(name);
  if (created) return created;
  for (var j = 0; j < root.children.numItems; j++) {
    var d = root.children[j];
    if (d.type === ProjectItemType.BIN && d.name === name) return d;
  }
  return root;
};

PDL._targetVideoTrack = function (seq) {
  for (var i = 0; i < seq.videoTracks.numTracks; i++) {
    var t = seq.videoTracks[i];
    try { if (t.isTargeted()) return t; } catch (e) {}
  }
  return seq.videoTracks[0];
};

PDL.videoClipCount = function () {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return 'ERR|No sequence';
    var n = 0;
    for (var i = 0; i < seq.videoTracks.numTracks; i++) n += seq.videoTracks[i].clips.numItems;
    return 'OK|' + n;
  } catch (e) {
    return 'ERR|' + e.toString();
  }
};

// Imports mediaPath into the bin (reusing it if already imported) and, when place is
// true, inserts or overwrites it at the playhead on the targeted video track.
PDL.importAndPlace = function (mediaPath, binName, mode, place) {
  try {
    var proj = app.project;
    if (!proj) return 'ERR|Open a project first';
    var item = PDL._findByPath(proj.rootItem, mediaPath);
    if (!item) {
      // No bin name: import into the project root, like dragging a file in from Explorer.
      var bin = binName ? PDL._bin(binName) : proj.rootItem;
      proj.importFiles([mediaPath], true, bin, false);
      item = PDL._findByPath(bin, mediaPath) || PDL._findByPath(proj.rootItem, mediaPath);
    }
    if (!item) return 'ERR|Premiere could not import the file';
    if (!place) return 'OK|imported';

    var seq = proj.activeSequence;
    if (!seq) return 'ERR|Open a sequence to place the clip on the timeline';
    var time = seq.getPlayerPosition();
    var track = PDL._targetVideoTrack(seq);
    if (mode === 'overwrite') track.overwriteClip(item, time.seconds);
    else track.insertClip(item, time.seconds);
    return 'OK|placed';
  } catch (e) {
    return 'ERR|' + e.toString();
  }
};
