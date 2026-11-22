(() => {
    const button = document.getElementById('td-share-view');
    const feedback = document.getElementById('td-share-status');
    const field = document.getElementById('td-share-url');
    let reset;
    button.addEventListener('click', async () => {
        clearTimeout(reset);
        field.hidden = true;
        try {
            await navigator.clipboard.writeText(window.location.href);
            feedback.textContent = 'Link copied.';
            reset = setTimeout(() => { feedback.textContent = ''; }, 3500);
        } catch (_) {
            field.value = window.location.href;
            field.hidden = false;
            field.focus();
            field.select();
            feedback.textContent = 'Copy the selected link.';
        }
    });
})();
