// The dry-run illustration. Nothing here talks to a network.
const byId = (id) => document.getElementById(id);
const dry = byId("dry");
const says = byId("says");
const review = byId("review");
let timer;

function finish(text) {
  clearInterval(timer);
  review.hidden = true;
  says.textContent = text;
}

function show() {
  clearInterval(timer);
  if (dry.checked) return finish("Dry run: BitBot would click here");
  says.textContent = "Needs your approval";
  review.hidden = false;
  let left = 20;
  const tick = () => {
    byId("left").textContent = `${left} s left`;
    if (left-- === 0) finish("No answer, so nothing was sent.");
  };
  tick();
  timer = setInterval(tick, 1000);
}

dry.addEventListener("change", show);
byId("yes").addEventListener("click", () => finish("You approved it. BitBot would send it now."));
byId("no").addEventListener("click", () => finish("You said no, so nothing was sent."));
show();
