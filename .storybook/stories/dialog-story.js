export function dialogStory(markup, bind = () => {}) {
  return () => {
    const wrapper = document.createElement("section");
    const dialog = document.createElement("dialog");
    dialog.setAttribute("aria-labelledby", "dialog-title");
    dialog.innerHTML = markup;
    wrapper.append(dialog);

    const reopen = document.createElement("button");
    reopen.className = "btn btn-outline";
    reopen.textContent = "Reopen dialog";
    reopen.hidden = true;
    wrapper.append(reopen);

    const focusReopen = () => {
      reopen.hidden = false;
      reopen.focus();
    };
    wrapper.addEventListener("submit", event => event.preventDefault());
    dialog.addEventListener("cancel", event => {
      event.preventDefault();
      dialog.close();
      focusReopen();
    });
    wrapper.addEventListener("click", event => {
      if (event.target.closest('[data-action="close"]')) {
        dialog.close();
        focusReopen();
      } else if (event.target === reopen) {
        reopen.hidden = true;
        if (dialog.isConnected && !dialog.open) dialog.showModal();
      }
    });
    bind(wrapper);
    requestAnimationFrame(() => {
      if (wrapper.isConnected && dialog.isConnected && !dialog.open) dialog.showModal();
    });
    return wrapper;
  };
}
