/*
 * A small stand-in for the page (owner: ui), enough for app/js/ui-view.js and app/js/main.js under
 * Node: createElement, appendChild, removeChild, firstChild, textContent, className and classList,
 * attributes, src, getElementById and key listeners. Markup is never parsed: innerHTML throws, so
 * a test fails if the app ever tries to use it.
 *
 * Helpers for the tests: findAll(node, test), byClass(node, name), textOf(node) (every text on the
 * screen, one piece per line) and pressKey(doc, code, extra) (sends a keydown to the listeners).
 * The page starts visible (doc.hidden false, doc.visibilityState 'visible'); setHidden(doc, hidden)
 * changes both and calls every visibilitychange listener. createFakeWindow() is a window with
 * addEventListener and fire(type), for pagehide and beforeunload.
 */
'use strict';

class FakeElement {
  constructor(doc, tag) {
    this.ownerDocument = doc;
    this.tagName = String(tag).toUpperCase();
    this.childNodes = [];
    this.parentNode = null;
    this.attributes = {};
    this.style = {};
    this.listeners = {};
    this._text = '';
    this._className = '';
  }

  get children() { return this.childNodes; }
  get firstChild() { return this.childNodes.length ? this.childNodes[0] : null; }

  get className() { return this._className; }
  set className(v) { this._className = String(v); }

  get id() { return this.attributes.id || ''; }
  set id(v) { this.attributes.id = String(v); }

  get src() { return this.attributes.src || ''; }
  set src(v) { this.attributes.src = String(v); }

  get classList() {
    const el = this;
    const list = () => el._className.split(/\s+/).filter(Boolean);
    return {
      add(...names) { const l = list(); names.forEach((n) => { if (!l.includes(n)) { l.push(n); } }); el._className = l.join(' '); },
      remove(...names) { el._className = list().filter((n) => !names.includes(n)).join(' '); },
      contains(n) { return list().includes(n); },
      toggle(n, on) {
        const has = list().includes(n);
        const want = on === undefined ? !has : Boolean(on);
        if (want && !has) { this.add(n); }
        if (!want && has) { this.remove(n); }
        return want;
      }
    };
  }

  get textContent() {
    return this.childNodes.length ? this.childNodes.map((c) => c.textContent).join('') : this._text;
  }

  set textContent(v) {
    this.childNodes.forEach((c) => { c.parentNode = null; });
    this.childNodes = [];
    this._text = v === undefined || v === null ? '' : String(v);
  }

  get innerHTML() { throw new Error('innerHTML is not used by the app'); }
  set innerHTML(v) { throw new Error('innerHTML is not used by the app'); }

  appendChild(child) {
    if (child.parentNode) { child.parentNode.removeChild(child); }
    if (this._text) { this._text = ''; }
    this.childNodes.push(child);
    child.parentNode = this;
    return child;
  }

  removeChild(child) {
    const i = this.childNodes.indexOf(child);
    if (i === -1) { throw new Error('not a child'); }
    this.childNodes.splice(i, 1);
    child.parentNode = null;
    return child;
  }

  setAttribute(name, value) {
    if (name === 'class') { this._className = String(value); return; }
    this.attributes[name] = String(value);
  }

  getAttribute(name) {
    if (name === 'class') { return this._className; }
    return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
  }

  hasAttribute(name) { return this.getAttribute(name) !== null; }

  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
}

function createFakeDocument() {
  const doc = {
    readyState: 'complete',
    hidden: false,
    visibilityState: 'visible',
    listeners: {},
    createElement(tag) { return new FakeElement(doc, tag); },
    getElementById(id) {
      const walk = (n) => {
        if (n.attributes && n.attributes.id === id) { return n; }
        for (const c of n.childNodes || []) {
          const f = walk(c);
          if (f) { return f; }
        }
        return null;
      };
      return walk(doc.body);
    },
    addEventListener(type, fn) { (doc.listeners[type] = doc.listeners[type] || []).push(fn); }
  };
  doc.documentElement = new FakeElement(doc, 'html');
  doc.body = new FakeElement(doc, 'body');
  doc.documentElement.appendChild(doc.body);
  const app = new FakeElement(doc, 'div');
  app.id = 'app';
  doc.body.appendChild(app);
  return doc;
}

function findAll(node, test) {
  const out = [];
  const walk = (n) => {
    if (test(n)) { out.push(n); }
    (n.childNodes || []).forEach(walk);
  };
  walk(node);
  return out;
}

function byClass(node, name) {
  return findAll(node, (n) => typeof n.className === 'string' && n.className.split(/\s+/).includes(name));
}

// Every piece of text on the screen, one per line (leaves only, in page order).
function textOf(node) {
  return findAll(node, (n) => n.childNodes.length === 0 && n._text).map((n) => n._text).join('\n');
}

// A keydown as the TV sends it; returns whether the app took it (preventDefault was called).
function pressKey(doc, code, extra) {
  let prevented = false;
  const ev = Object.assign({ keyCode: code, repeat: false, preventDefault() { prevented = true; } }, extra || {});
  (doc.listeners.keydown || []).forEach((fn) => fn(ev));
  (doc.listeners.keyup || []).forEach((fn) => fn({ keyCode: code }));
  return prevented;
}

// The page is hidden (the Home key, the app list) or shown again, as the TV tells the page.
function setHidden(doc, hidden) {
  doc.hidden = Boolean(hidden);
  doc.visibilityState = hidden ? 'hidden' : 'visible';
  (doc.listeners.visibilitychange || []).slice().forEach((fn) => fn({ type: 'visibilitychange' }));
}

// A window with page events only: addEventListener and fire(type).
function createFakeWindow() {
  const win = {
    listeners: {},
    addEventListener(type, fn) { (win.listeners[type] = win.listeners[type] || []).push(fn); },
    fire(type) {
      let prevented = false;
      const ev = { type, preventDefault() { prevented = true; } };
      (win.listeners[type] || []).slice().forEach((fn) => fn(ev));
      return { prevented, returnValue: ev.returnValue };
    }
  };
  return win;
}

module.exports = { FakeElement, createFakeDocument, findAll, byClass, textOf, pressKey, setHidden, createFakeWindow };
