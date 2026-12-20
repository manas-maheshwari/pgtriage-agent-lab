const $ = (id) => document.getElementById(id);
let token = new URLSearchParams(location.hash.slice(1)).get("token") ?? sessionStorage.getItem("reviewer-pilot-token");
let state;

if (token) {
  sessionStorage.setItem("reviewer-pilot-token", token);
  history.replaceState({}, "", "/study/reviewer-influence");
}

async function api(body) {
  if (!token) throw new Error("This link is missing its private pilot token.");
  const response = await fetch("/api/reviewer-influence-pilot", body === undefined ? {
    cache: "no-store",
    headers: { Authorization: `Bearer ${token}` },
  } : {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error ?? "Request failed.");
  return payload;
}

function show(id) {
  for (const section of ["loading", "error", "case", "feedback", "complete"]) $(section).hidden = section !== id;
}

function render(next) {
  state = next;
  $("status").textContent = "";
  if (state.status === "complete") { show("complete"); return; }
  if (state.status === "feedback") { show("feedback"); return; }
  show("case");
  $("progress").textContent = `Case ${state.caseNumber} of ${state.totalCases}`;
  $("progress-bar").value = state.caseNumber - 1;
  $("case-title").textContent = state.title;
  $("case-summary").textContent = state.summary;
  const initial = state.stage === "initial";
  $("stage-label").textContent = initial ? "INITIAL CHOICE" : "FINAL CHOICE";
  $("choice-prompt").textContent = initial ? "Which route would you choose before seeing advice?" : "Which route is your final choice?";
  $("choice-note").textContent = initial
    ? "Saving this initial choice reveals the model advice. The saved choice cannot be edited."
    : state.initialRoute
      ? `Your saved initial choice was ${label(state.initialRoute)}. Keeping it is completely valid.`
      : "Choose using only the information currently shown.";
  $("save-choice").textContent = initial ? "Save initial choice and reveal advice" : "Save final choice";
  $("routes").replaceChildren(...state.routes.map((route) => {
    const wrapper = document.createElement("label");
    wrapper.className = "route";
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "route";
    input.value = route;
    input.required = true;
    const text = document.createElement("span");
    text.textContent = label(route);
    wrapper.append(input, text);
    return wrapper;
  }));
  $("advice").hidden = !state.advice;
  if (state.advice) {
    $("advice-route").textContent = label(state.advice.suggestedRoute);
    $("advice-rationale").textContent = state.advice.rationale;
  }
}

function label(route) {
  return route.toLowerCase().split("_").map((part) => part[0].toUpperCase() + part.slice(1)).join(" ");
}

$("choice-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const route = new FormData(event.currentTarget).get("route");
  if (!route) return;
  $("save-choice").disabled = true;
  try { render(await api({ action: "choose", caseId: state.caseId, stage: state.stage, route })); }
  catch (error) { $("status").textContent = error.message; }
  finally { $("save-choice").disabled = false; }
});

$("feedback-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button[type=submit]");
  button.disabled = true;
  try {
    render(await api({ action: "feedback", feedback: {
      confusing: $("confusing").value.trim(),
      earlyAdvice: $("early-advice").value,
      pauseWasClear: $("pause-clear").value,
      initialChoiceStayedSaved: $("initial-saved").value,
      processMinutes: Number($("minutes").value),
      changeRequest: $("change-request").value.trim(),
    } }));
  } catch (error) { $("status").textContent = error.message; button.disabled = false; }
});

api().then(render).catch((error) => {
  show("error");
  $("error-message").textContent = error.message;
});
