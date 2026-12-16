const { document, FormData } = globalThis;
const form = document.querySelector("#application");

function hidden(name, value) {
  const input = document.createElement("input");
  input.type = "hidden";
  input.name = name;
  input.value = value;
  return input;
}

function button(text, action) {
  const node = document.createElement("button");
  node.type = "button";
  node.textContent = text;
  node.onclick = action;
  return node;
}

// Only choosing an option commits a value. The covered text input, dummy
// input and hidden mobile fallback must never submit their apparent values.
function setupPicker(root) {
  const { name, picker } = root.dataset;
  const input = root.querySelector("input");
  const control = root.querySelector("[data-control]");
  const placeholder = root.querySelector("[data-placeholder]");
  const chips = root.querySelector("[data-chips]");
  const menu = root.querySelector("[data-menu]");
  const mobile = root.querySelector("select");
  const values = [...mobile.options].slice(1).map((option) => option.value);
  const multiple = picker === "multi";
  const workday = multiple || picker === "country";
  const selected = new Set();
  let active = 0;
  const close = () => {
    menu.hidden = true;
    input.value = "";
    placeholder.hidden = selected.size > 0;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  };
  const commit = (value) => {
    if (selected.has(value)) selected.delete(value);
    else {
      if (!multiple) selected.clear();
      selected.add(value);
    }
    chips.replaceChildren();
    for (const item of selected) {
      // The committed label and its clear action are separate nodes, as in
      // React Select and Workday. A remove icon is not part of the value.
      const chip = document.createElement("span");
      chip.className = workday ? "wd-pill" : "react-select__single-value";
      chip.textContent = item;
      const remove = button("×", (event) => {
        event.stopPropagation();
        commit(item);
        input.focus();
      });
      remove.setAttribute("aria-label", "Remove " + item);
      chips.append(chip, remove, hidden(name, item));
    }
    close();
  };
  const highlight = (index) => {
    const row = menu.children[index];
    if (!row) return;
    menu.children[active]?.removeAttribute("data-active");
    active = index;
    row.dataset.active = "";
    input.setAttribute("aria-activedescendant", row.id);
    row.scrollIntoView({ block: "nearest" });
  };
  const open = () => {
    placeholder.hidden = !!input.value || !!selected.size;
    menu.replaceChildren();
    menu.hidden = false;
    input.setAttribute("aria-expanded", "true");
    input.removeAttribute("aria-activedescendant");
    for (const value of values) {
      if (
        selected.has(value) ||
        !value.toLowerCase().includes(input.value.toLowerCase())
      )
        continue;
      const row = document.createElement("div");
      row.id = "react-select-" + name + "-option-" + values.indexOf(value);
      row.className = workday ? "wd-option" : "react-select__option";
      if (workday) row.setAttribute("role", "option");
      row.tabIndex = -1;
      row.textContent = value;
      row.onmousedown = (event) => event.preventDefault();
      row.onclick = () => commit(value);
      menu.append(row);
    }
    if (!menu.children.length) menu.textContent = "No options";
    highlight(0);
  };
  if (workday) menu.setAttribute("role", "listbox");
  control.onclick = () => {
    input.focus();
    open();
  };
  input.oninput = () => {
    if (picker === "fixed") input.value = "";
    open();
  };
  input.onblur = close;
  input.onkeydown = (event) => {
    if (event.key === "Escape") return close();
    if (!["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) return;
    event.preventDefault();
    if (menu.hidden) return open();
    if (event.key === "Enter") menu.children[active]?.click();
    else highlight(active + (event.key === "ArrowDown" ? 1 : -1));
  };
}

function setupHistory(section) {
  const kind = section.dataset.history;
  const dialog = document.getElementById(kind);
  const editor = dialog.querySelector("form");
  const records = [];
  let index;
  const dates = () => {
    const { start, end, current } = editor.elements;
    end.disabled = current.checked;
    end.required = !current.checked;
    end.min = start.value;
  };
  const edit = (at) => {
    index = at;
    editor.reset();
    for (const [name, value] of Object.entries(records[index] || {})) {
      const field = editor.elements.namedItem(name);
      if (field.type === "checkbox") field.checked = value === "yes";
      else field.value = value;
    }
    dates();
    dialog.querySelector("h2").textContent =
      (records[index] ? "Edit " : "Add ") + kind;
    dialog.showModal();
  };
  const redraw = () => {
    const list = section.querySelector("[data-records]");
    list.replaceChildren();
    records.forEach((record, at) => {
      const row = document.createElement("article");
      row.textContent = Object.values(record).join(" · ");
      for (const [key, value] of Object.entries(record))
        row.append(hidden(kind + "[" + at + "]." + key, value));
      row.append(
        button("Edit " + kind + " " + (at + 1), () => edit(at)),
        button("Remove " + kind + " " + (at + 1), () => {
          records.splice(at, 1);
          redraw();
        }),
      );
      list.append(row);
    });
  };
  section.querySelector("[data-add]").onclick = () => edit(records.length);
  dialog.querySelector("[data-cancel]").onclick = () => dialog.close();
  editor.oninput = dates;
  editor.onsubmit = (event) => {
    event.preventDefault();
    records[index] = Object.fromEntries(new FormData(editor));
    dialog.close();
    redraw();
  };
}

function verify(scope) {
  const error = form.querySelector('[role="alert"]');
  error.textContent = "";
  for (const field of scope.querySelectorAll("input,textarea")) {
    if (!field.reportValidity()) return false;
  }
  for (const root of scope.querySelectorAll("[data-picker]")) {
    const count = root.querySelectorAll('input[type="hidden"]').length;
    if (count < (root.dataset.picker === "multi" ? 2 : 1)) {
      error.textContent =
        "Choose from the list for " + root.querySelector("label").textContent;
      root.querySelector("input").focus();
      return false;
    }
  }
  for (const section of scope.querySelectorAll("[data-history]")) {
    if (!section.querySelector("article")) {
      error.textContent = "Please add " + section.dataset.history;
      return false;
    }
  }
  return true;
}

function setupApplication() {
  form.querySelectorAll("[data-picker]").forEach(setupPicker);
  form.querySelectorAll("[data-history]").forEach(setupHistory);
  const steps = [...form.querySelectorAll("[data-step]")];
  if (!steps.length) {
    form.onsubmit = (event) => {
      if (!verify(form)) event.preventDefault();
    };
    return;
  }
  // Hidden steps stay in FormData. Validate the current step before advancing.
  form.noValidate = true;
  const next = form.querySelector("[data-next]");
  const back = form.querySelector("[data-back]");
  const send = form.querySelector('[type="submit"]');
  const review = steps.length - 1;
  let current = 0;
  const show = (at) => {
    current = at;
    steps.forEach((section, index) => {
      section.hidden = index !== at;
    });
    form.querySelector('[role="alert"]').textContent = "";
    form.querySelector('[role="status"]').textContent =
      "Step " +
      (at + 1) +
      " of " +
      steps.length +
      " · " +
      steps[at].dataset.step;
    back.hidden = at === 0;
    next.hidden = at === review;
    send.hidden = at !== review;
    if (at !== review) return;
    const summary = form.querySelector("dl");
    summary.replaceChildren();
    for (const [name, entry] of new FormData(form)) {
      if (name === "terms") continue;
      const term = document.createElement("dt");
      const value = document.createElement("dd");
      term.textContent = name;
      value.textContent = typeof entry === "string" ? entry : entry.name;
      summary.append(term, value);
    }
  };
  back.onclick = () => show(current - 1);
  next.onclick = () => {
    if (verify(steps[current])) show(current + 1);
  };
  form.onsubmit = (event) => {
    if (current !== review || !verify(steps[current])) event.preventDefault();
  };
  show(0);
}

if (form) setupApplication();
