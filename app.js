// Belpagina voor de kinderen. De geheime link bevat na het #-teken:
//   u = adres van de LiveKit-server (wss://…), t = toegangssleutel van dit kind.
// Het deel na # gaat nooit mee naar de server die deze pagina host.
"use strict";

const { Room, RoomEvent, Track, DisconnectReason, createLocalAudioTrack } = LivekitClient;

const MAM = "mam"; // identiteit van de app op mams telefoon
const TOPIC = "meekijken"; // zelfde als Signal.TOPIC in de Android-app
const SOURCE_TEXT = {
  bril: "Je ziet wat haar bril ziet",
  telefoon: "Je ziet wat haar telefoon ziet",
  uit: "Mam heeft haar beeld uitgezet",
};

const $ = (id) => document.getElementById(id);
const ui = {
  who: $("who"), status: $("status-text"), stage: $("stage"), video: $("video"), source: $("source"),
  call: $("call"), hangup: $("hangup"), tools: $("incall-tools"), mic: $("mic"), photo: $("photo"), full: $("full"),
};

/** idle | ringing | incall */
let phase = "idle";
let micTrack = null;
let ringTimer = null;
let kicked = false; // dezelfde link is elders geopend
const room = new Room({ adaptiveStream: true, dynacast: true });

// ------------------------------------------------------------------ start

// Een nieuwe link geplakt in een al geopend tabblad: opnieuw beginnen.
window.addEventListener("hashchange", () => location.reload());

const params = new URLSearchParams(location.hash.slice(1));
const url = params.get("u");
const token = params.get("t");
if (!url || !token) {
  setStatus("Deze link is niet compleet. Vraag een nieuwe link aan wie dit heeft ingesteld.");
  render();
} else {
  ui.who.textContent = `Ingelogd als ${nameFromToken(token) ?? "onbekend"}`;
  connect();
}

async function connect() {
  setStatus("Verbinden…");
  try {
    await room.connect(url, token, { autoSubscribe: true });
    updateReachable();
  } catch (e) {
    console.error(e);
    setStatus("Verbinden lukt niet. Klopt de link nog? De pagina probeert het zo vanzelf opnieuw.");
    setTimeout(connect, 30_000);
  }
}

// ------------------------------------------------------------------ gebeurtenissen

room
  .on(RoomEvent.ParticipantConnected, updateReachable)
  .on(RoomEvent.ParticipantDisconnected, (p) => {
    if (p.identity === MAM && phase !== "idle") endCall("De verbinding met mam is verbroken.");
    updateReachable();
  })
  .on(RoomEvent.Reconnecting, () => setStatus("Verbinding even weg, opnieuw verbinden…"))
  .on(RoomEvent.Reconnected, updateReachable)
  .on(RoomEvent.Disconnected, (reason) => {
    if (reason === DisconnectReason.DUPLICATE_IDENTITY) {
      // Dezelfde link is in een ander tabblad of op een ander apparaat geopend. Niet
      // terugvechten (dan gooien ze elkaar steeds om de beurt uit de verbinding).
      kicked = true;
      if (phase !== "idle") endCall("");
      setStatus("Deze link is ergens anders geopend (ander tabblad of apparaat). Bel vanaf daar, of laad deze pagina opnieuw om hier te bellen.");
      render();
      return;
    }
    if (phase !== "idle") endCall("Verbinding verbroken.");
    setStatus("Verbinding verbroken. Opnieuw verbinden…");
    setTimeout(connect, 3_000);
  })
  .on(RoomEvent.TrackSubscribed, (track, _pub, participant) => {
    if (participant.identity !== MAM) return;
    if (track.kind === Track.Kind.Video) {
      track.attach(ui.video);
      ui.stage.hidden = false;
    } else if (track.kind === Track.Kind.Audio) {
      const el = track.attach();
      el.dataset.mam = "1";
      document.body.appendChild(el);
    }
  })
  .on(RoomEvent.TrackUnsubscribed, (track) => {
    track.detach().forEach((el) => { if (el !== ui.video) el.remove(); });
  })
  .on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => {
    if (topic !== TOPIC || participant?.identity !== MAM) return;
    let msg;
    try { msg = JSON.parse(new TextDecoder().decode(payload)); } catch { return; }
    onSignal(msg);
  });

async function onSignal(msg) {
  switch (msg.t) {
    case "accepted":
      if (phase !== "ringing") return;
      clearTimeout(ringTimer);
      phase = "incall";
      if (micTrack) await room.localParticipant.publishTrack(micTrack);
      setStatus("Je praat met mam.");
      render();
      break;
    case "declined": endCall("Mam kan nu niet. Probeer het later nog eens."); break;
    case "busy": endCall("Mam is al in gesprek met iemand anders."); break;
    case "noanswer": endCall("Mam nam niet op."); break;
    case "hangup": endCall("Mam heeft opgehangen."); break;
    case "source":
      ui.source.textContent = SOURCE_TEXT[msg.v] ?? "";
      break;
  }
}

// ------------------------------------------------------------------ knoppen

ui.call.onclick = async () => {
  if (phase !== "idle") return;
  phase = "ringing";
  render();
  setStatus("Gaat over bij mam…");
  // Zelfde klik: geluid mag spelen, en vraag nu al om de microfoon, zodat dat
  // niet pas gebeurt als mam heeft opgenomen.
  await room.startAudio();
  try {
    micTrack = await createLocalAudioTrack({ echoCancellation: true, noiseSuppression: true });
  } catch (e) {
    console.warn("Geen microfoon", e);
    micTrack = null;
  }
  if (phase !== "ringing") return; // intussen opgehangen
  await send({ t: "call" });
  ringTimer = setTimeout(() => {
    if (phase === "ringing") { send({ t: "cancel" }); endCall("Mam nam niet op."); }
  }, 60_000);
};

ui.hangup.onclick = async () => {
  if (phase === "ringing") await send({ t: "cancel" });
  if (phase === "incall") await send({ t: "hangup" });
  endCall("Opgehangen.");
};

ui.mic.onclick = async () => {
  if (!micTrack) return;
  if (micTrack.isMuted) { await micTrack.unmute(); ui.mic.textContent = "Microfoon uit"; }
  else { await micTrack.mute(); ui.mic.textContent = "Microfoon aan"; }
};

ui.photo.onclick = () => {
  const v = ui.video;
  if (!v.videoWidth) return;
  const c = document.createElement("canvas");
  c.width = v.videoWidth;
  c.height = v.videoHeight;
  c.getContext("2d").drawImage(v, 0, 0);
  c.toBlob((blob) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `meekijken-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  }, "image/png");
};

ui.full.onclick = () => {
  const el = ui.stage;
  if (document.fullscreenElement) document.exitFullscreen();
  else if (el.requestFullscreen) el.requestFullscreen();
  else if (ui.video.webkitEnterFullscreen) ui.video.webkitEnterFullscreen(); // iPhone
};

// ------------------------------------------------------------------ hulp

async function send(msg) {
  try {
    await room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify(msg)), {
      reliable: true, topic: TOPIC, destinationIdentities: [MAM],
    });
  } catch (e) {
    console.error("Versturen mislukt", e);
  }
}

function endCall(text) {
  clearTimeout(ringTimer);
  phase = "idle";
  if (micTrack) {
    room.localParticipant.unpublishTrack(micTrack).catch(() => {});
    micTrack.stop();
    micTrack = null;
  }
  ui.mic.textContent = "Microfoon uit";
  ui.source.textContent = "";
  ui.video.srcObject = null;
  ui.stage.hidden = true;
  document.querySelectorAll("audio[data-mam]").forEach((el) => el.remove());
  render();
  setStatus(text);
  setTimeout(() => { if (phase === "idle") updateReachable(); }, 6_000);
}

function mamOnline() {
  return room.remoteParticipants.has(MAM);
}

function updateReachable() {
  if (phase !== "idle" || kicked) return;
  setStatus(mamOnline()
    ? "Mam is bereikbaar."
    : "Mam is nu niet bereikbaar (telefoon uit of geen internet).");
  render();
}

function render() {
  ui.call.hidden = phase !== "idle" || kicked;
  ui.call.disabled = !mamOnline();
  ui.hangup.hidden = phase === "idle";
  ui.tools.hidden = phase !== "incall";
}

function setStatus(text) {
  ui.status.textContent = text;
}

/** De naam uit de sleutel, alleen om te tonen (de server controleert de sleutel). */
function nameFromToken(jwt) {
  try {
    const body = jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(decodeURIComponent(escape(atob(body)))).name ?? null;
  } catch {
    return null;
  }
}
