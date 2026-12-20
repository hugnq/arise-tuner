import {TESTER_GROUP, validConfigValue} from './panels-bridge.js?v=26';

const mechanismNames = ['Shooter', 'Intake', 'Turret'];

function add(parent, tag, text = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  parent.append(element);
  return element;
}

/** Renders the complete native Panels registry and dedicated mechanism controls. */
export function mountMechanismTester(bridge, root = document.getElementById('page-mechanisms')) {
  const $ = selector => root.querySelector(selector);
  const rendered = new Map();
  let lastFrame = 0;
  let simulation = false;

  function render(parent, field, prefix = '') {
    const name = prefix + field.fieldName;
    if (field.customValues?.length) {
      for (const child of field.customValues) render(parent, child, name + '.');
      return;
    }
    const label = add(parent, 'label', name);
    label.title = (field.className || '') + ' · ' + field.type;
    const bool = field.type === 'BOOLEAN';
    const input = add(label, !bool && field.possibleValues ? 'select' : 'input');
    if (bool) input.type = 'checkbox';
    else if (field.possibleValues) {
      for (const option of field.possibleValues) add(input, 'option', option);
    } else if (!['INT','LONG','FLOAT','DOUBLE','STRING'].includes(field.type)) input.disabled = true;

    function update() {
      if (bool) input.checked = field.value === 'true';
      else input.value = field.value;
    }
    rendered.set(field.id, update);
    update();
    input.onchange = () => {
      const value = bool ? String(input.checked) : input.value;
      if (!validConfigValue(field, value)) {
        input.setCustomValidity('Invalid ' + field.type);
        input.reportValidity();
        input.oninput = () => input.setCustomValidity('');
        return;
      }
      input.setCustomValidity('');
      if (!bridge.writeId(field.id, value)) {
        update();
        $('#mechanismConnection').textContent = bridge.lastError;
      }
    };
  }

  function build(groups) {
    rendered.clear();
    for (const selector of ['#mechanismCards','#registry','#controls']) $(selector).replaceChildren();
    const cards = mechanismNames.map(name => {
      const card = add($('#mechanismCards'), 'article');
      card.className = 'mechanism-card';
      add(card, 'h2', name === 'Intake' ? 'Intake / transfer' : name);
      add(card, 'output', 'Waiting for tester telemetry').id = 'mechanism' + name;
      return card;
    });
    for (const [group, fields] of Object.entries(groups)) {
      if (!Array.isArray(fields)) continue;
      if (group === TESTER_GROUP) {
        for (const field of fields) {
          if (field.fieldName === 'ariseHeartbeat') continue;
          const i = mechanismNames.findIndex(name => field.fieldName.startsWith(name.toLowerCase()));
          render(cards[i] || $('#controls'), field);
        }
      } else {
        const details = add($('#registry'), 'details');
        add(details, 'summary', group);
        for (const field of fields) render(details, field);
      }
    }
    $('#mechanismFields').disabled = !bridge.ready || simulation;
  }

  function updateConnection() {
    $('#mechanismFields').disabled = !bridge.ready || simulation;
    if (simulation) {
      $('#mechanismConnection').textContent = 'Simulation is active · switch to Live to edit robot controls';
      return;
    }
    if (!bridge.ready) {
      $('#mechanismConnection').textContent = 'Disconnected · reconnecting';
      $('#mechanismMaster').textContent = 'Controls unavailable until Panels reconnects.';
      lastFrame = 0;
      return;
    }
    $('#mechanismConnection').textContent = bridge.getField(TESTER_GROUP,'masterEnable')
      ? bridge.leaseActive ? 'Panels connected · Arise control active' : 'Panels connected · controls ready'
      : 'Panels connected · Combined tester configuration missing';
  }

  bridge.subscribe((type, data) => {
    if (type === 'config') {
      build(data);
      updateConnection();
    } else if (type === 'changes') {
      for (const field of data) rendered.get(field.id)?.();
      updateConnection();
    } else if (type === 'status') updateConnection();
    else if (type === 'lines') {
      lastFrame = performance.now();
      for (const name of ['Master', ...mechanismNames]) {
        const line = data.find(l => typeof l === 'string' && l.startsWith(name + ': '));
        if (line && $('#mechanism' + name)) $('#mechanism' + name).textContent = line.slice(name.length + 2);
      }
    }
  });

  setInterval(() => {
    if (!bridge.ready || (lastFrame && performance.now() - lastFrame <= 1800)) return;
    $('#mechanismMaster').textContent = 'Select Combined Mechanism Testing and press INIT / START on Driver Station.';
    for (const name of mechanismNames) {
      if ($('#mechanism' + name)) $('#mechanism' + name).textContent = 'Waiting for tester telemetry';
    }
  }, 250);

  build(bridge.groups);
  updateConnection();
  return {
    setSimulation(enabled) {
      simulation = enabled;
      updateConnection();
    }
  };
}
