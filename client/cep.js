// Thin bridge to CEP: replaces Adobe's CSInterface.js for the few calls this panel needs.
(function () {
  var cep = window.__adobe_cep__;
  var nodeRequire = window.cep_node ? window.cep_node.require : window.require;
  var nodeProcess = window.cep_node ? window.cep_node.process : window.process;

  function extensionPath() {
    var p;
    if (cep) {
      p = decodeURI(cep.getSystemPath('extension'));
    } else {
      p = decodeURIComponent(new URL('..', location.href).pathname);
    }
    p = p.replace(/^file:\/\//, '');
    // Windows: "/C:/Users/..." -> "C:/Users/..."
    if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
    return p.replace(/\/$/, '');
  }

  var root = extensionPath();
  var path = nodeRequire('path');

  // Load our Node modules fresh on every panel load, so a self-update takes effect on reload.
  function load(name) {
    var file = path.join(root, 'node', name + '.js');
    Object.keys(nodeRequire.cache || {}).forEach(function (k) {
      if (k.indexOf(path.join(root, 'node')) === 0) delete nodeRequire.cache[k];
    });
    return nodeRequire(file);
  }

  function evalScript(script) {
    return new Promise(function (resolve) {
      if (!cep) return resolve('ERR|Not running inside Premiere Pro');
      cep.evalScript(script, function (res) { resolve(res == null ? '' : String(res)); });
    });
  }

  // Re-evaluate the host script so ExtendScript changes from an update apply without restart.
  function loadHostScript() {
    var jsx = path.join(root, 'host', 'premiere.jsx').replace(/\\/g, '/');
    return evalScript('$.evalFile(File(' + JSON.stringify(jsx) + '))');
  }

  function pickFolder(title, initial) {
    if (window.cep && window.cep.fs && window.cep.fs.showOpenDialogEx) {
      var r = window.cep.fs.showOpenDialogEx(false, true, title, initial);
      return r && r.data && r.data[0] ? r.data[0] : null;
    }
    if (window.cep && window.cep.fs && window.cep.fs.showOpenDialog) {
      var r2 = window.cep.fs.showOpenDialog(false, true, title, initial);
      return r2 && r2.data && r2.data[0] ? r2.data[0] : null;
    }
    return window.prompt(title, initial);
  }

  function openUrl(url) {
    if (window.cep && window.cep.util) window.cep.util.openURLInDefaultBrowser(url);
    else window.open(url);
  }

  function openFolder(dir) {
    var cp = nodeRequire('child_process');
    var cmd = nodeProcess.platform === 'win32' ? 'explorer.exe' : nodeProcess.platform === 'darwin' ? 'open' : 'xdg-open';
    cp.spawn(cmd, [dir], { detached: true, stdio: 'ignore' }).unref();
  }

  window.Host = {
    root: root,
    inPremiere: !!cep,
    require: nodeRequire,
    load: load,
    evalScript: evalScript,
    loadHostScript: loadHostScript,
    pickFolder: pickFolder,
    openUrl: openUrl,
    openFolder: openFolder,
  };
})();
