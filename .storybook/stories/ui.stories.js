import { cardGrid } from "../../web/views.mjs";
import { encryptionKeyForm, userSettings } from "../../web/dialogs.mjs";

function dialogStory(markup) {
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
    requestAnimationFrame(() => {
      if (wrapper.isConnected && dialog.isConnected && !dialog.open) dialog.showModal();
    });
    return wrapper;
  };
}

export default { title: "Hestia/Interface" };

export const UserSettings = {
  render: dialogStory(userSettings("light"))
};

export const LockedEncryptionKey = {
  render: dialogStory(encryptionKeyForm(false))
};

export const AidBoardEmpty = {
  render: () => {
    const state = { circle: { records: [], members: [], plugins: [], timeZone: "UTC" } };
    const main = document.createElement("main");
    main.innerHTML = `<h1>Aid board</h1>${cardGrid(state, [], "No activities yet. Add an activity to coordinate help.")}`;
    return main;
  }
};
