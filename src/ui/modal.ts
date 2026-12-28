export function showMessageModal(title: string, message: string): void {
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";

  const dialog = document.createElement("div");
  dialog.className = "modal-dialog";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");

  const heading = document.createElement("h2");
  heading.textContent = title;

  const text = document.createElement("p");
  text.textContent = message;

  const okButton = document.createElement("button");
  okButton.type = "button";
  okButton.className = "modal-ok-btn modal-primary-btn";
  okButton.textContent = "OK";

  const close = () => {
    backdrop.remove();
    window.removeEventListener("keydown", onKeyDown);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" || e.key === "Enter") {
      e.preventDefault();
      close();
    }
  };

  okButton.addEventListener("click", close);
  backdrop.addEventListener("pointerdown", (e) => {
    if (e.target === backdrop) {
      close();
    }
  });

  dialog.append(heading, text, okButton);
  backdrop.appendChild(dialog);
  document.body.appendChild(backdrop);
  window.addEventListener("keydown", onKeyDown);
  okButton.focus();
}

export function showConfirmModal(title: string, message: string, onConfirm: () => void): void {
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";

  const dialog = document.createElement("div");
  dialog.className = "modal-dialog";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");

  const heading = document.createElement("h2");
  heading.textContent = title;

  const text = document.createElement("p");
  text.textContent = message;

  const buttons = document.createElement("div");
  buttons.className = "modal-buttons";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.textContent = "Cancel";
  const okBtn = document.createElement("button");
  okBtn.type = "button";
  okBtn.className = "modal-ok-btn modal-primary-btn";
  okBtn.textContent = "OK";

  const close = () => {
    backdrop.remove();
    window.removeEventListener("keydown", onKeyDown);
  };
  const confirm = () => {
    close();
    onConfirm();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "Enter") {
      e.preventDefault();
      confirm();
    }
  };

  cancelBtn.addEventListener("click", close);
  okBtn.addEventListener("click", confirm);
  backdrop.addEventListener("pointerdown", (e) => {
    if (e.target === backdrop) {
      close();
    }
  });

  buttons.append(cancelBtn, okBtn);
  dialog.append(heading, text, buttons);
  backdrop.appendChild(dialog);
  document.body.appendChild(backdrop);
  window.addEventListener("keydown", onKeyDown);
  cancelBtn.focus();
}
