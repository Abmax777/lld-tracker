{
  const f = document.getElementById("f");
  const pw = document.getElementById("pw");
  const msg = document.getElementById("msg");
  const go = document.getElementById("go");
  pw.addEventListener("input", () => (msg.textContent = ""));
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!pw.value) { msg.textContent = "Enter the password first"; return; }
    go.disabled = true;
    try {
      const r = await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: pw.value }),
      });
      if (r.ok) { location.href = "/"; return; }
      const body = await r.json().catch(() => ({}));
      msg.textContent = body.error || "Couldn't log in";
    } catch {
      msg.textContent = "Can't reach the server. If it was asleep, try again in a few seconds.";
    }
    go.disabled = false;
  });
}
