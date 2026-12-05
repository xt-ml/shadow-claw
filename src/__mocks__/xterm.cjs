class Terminal {
  constructor(options = {}) {
    this.options = options;
    this.cols = typeof options.cols === "number" ? options.cols : 80;
    this.rows = typeof options.rows === "number" ? options.rows : 24;
    this.element = null;
    this.writtenChunks = [];
    this.bufferText = "";
    this.focused = false;
    this.disposed = false;
    this.selection = "";
    this._dataListeners = new Set();
    this._resizeListeners = new Set();
    this._customKeyHandler = null;
  }

  open(parent) {
    if (!parent) {
      return;
    }
    const root = parent.ownerDocument.createElement("div");
    root.className = "xterm";
    const rowsEl = parent.ownerDocument.createElement("div");
    rowsEl.className = "xterm-rows";
    rowsEl.textContent = this.bufferText;
    root.appendChild(rowsEl);
    parent.appendChild(root);
    this.element = root;
    this._rowsEl = rowsEl;
  }

  write(data, callback) {
    const chunk = typeof data === "string" ? data : String(data);
    this.writtenChunks.push(chunk);
    this.bufferText += chunk;
    if (this._rowsEl) {
      this._rowsEl.textContent = this.bufferText;
    }
    if (typeof callback === "function") {
      callback();
    }
  }

  clear() {
    this.writtenChunks = [];
    this.bufferText = "";
    if (this._rowsEl) {
      this._rowsEl.textContent = "";
    }
  }

  reset() {
    this.clear();
  }

  focus() {
    this.focused = true;
  }

  blur() {
    this.focused = false;
  }

  resize(cols, rows) {
    this.cols = cols;
    this.rows = rows;
    this._resizeListeners.forEach((cb) => cb({ cols, rows }));
  }

  dispose() {
    this.disposed = true;
    this._dataListeners.clear();
    this._resizeListeners.clear();
  }

  onData(cb) {
    this._dataListeners.add(cb);
    return {
      dispose: () => {
        this._dataListeners.delete(cb);
      },
    };
  }

  onResize(cb) {
    this._resizeListeners.add(cb);
    return {
      dispose: () => {
        this._resizeListeners.delete(cb);
      },
    };
  }

  attachCustomKeyEventHandler(fn) {
    this._customKeyHandler = fn;
  }

  hasSelection() {
    return this.selection.length > 0;
  }

  getSelection() {
    return this.selection;
  }

  _emitData(data) {
    this._dataListeners.forEach((cb) => cb(data));
  }

  _invokeKeyEvent(event) {
    if (typeof this._customKeyHandler === "function") {
      return this._customKeyHandler(event);
    }
    return true;
  }
}

module.exports = { Terminal };
