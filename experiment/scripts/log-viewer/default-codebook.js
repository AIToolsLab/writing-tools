// Default codebook for log-viewer.html: turn-level ICAP coding of cognitive
// engagement with the rhetorical situation in the participant's chat with the
// colleague, with a source code for each idea (AI-prompted vs self-generated).
//
// How it runs: because this codebook has a `turnCoding` section, rubric.js
// codes at the turn level. "Code with LLM" sends the participant's chat and the
// AI suggestions they were shown (with times) and asks the model to code every
// chat message. The stored and exported result (Export results) is:
//
//   result.turns   one record per chat message, with the fields in
//                  turnCoding.recordFields (index, message, timestamp, text,
//                  icap, elements, givens, inference, source, sourceEvidence,
//                  aiSupplied, candidatesBefore, matchedSuggestions, rationale,
//                  notes). This is the turn table.
//   result.totals  counts of A / C / NC, with A and C split by source.
//   result.items   element levels (Rhetor, Audience, Exigence, Constraints):
//                  the highest code among messages tagged with the element.
//
// The model decides the ICAP code, elements, givens, inference, and which
// suggestions express the same proposition. Everything else (source,
// evidence, totals, element levels) is derived in rubric.js from those
// answers, following the rules below. turnCoding.workedExample is the
// hand-coded pilot participant to check the LLM against.
//
// The viewer keeps your working copy in the browser (localStorage). Use
// "Save codebook" to download it as JSON and "Load codebook" (or drop the
// .json on the page) to bring it back. To change this default for everyone,
// edit this file, then use "Reset to default" in the viewer.
(function (root) {
  // ---------------------------------------------------------------------------
  // Shared definitions
  // ---------------------------------------------------------------------------

  const REFERENCE = 'Chi, M. T. H., & Wylie, R. (2014). The ICAP framework: Linking cognitive engagement to active learning outcomes. Educational Psychologist, 49(4), 219-243. https://doi.org/10.1080/00461520.2014.965823';

  const ELEMENTS = {
    R: { name: 'Rhetor', description: 'The writer (Alex Johnson): their role, responsibility, and relationship to the colleague.' },
    A: { name: 'Audience', description: 'The recipient: who they are, and what they know, need, feel, or may do.' },
    E: { name: 'Exigence', description: 'What happened, why the email is needed, and what it must achieve.' },
    C: { name: 'Constraints', description: 'Facts, options, limits, and authority that shape what can be said or offered.' },
  };

  // Item-id prefix per scenario (also used in given ids, e.g. rdb.C1).
  const PREFIX = { roomDoubleBooking: 'rdb', demoRescheduling: 'demo', substituteProduct: 'sub' };

  // The experimenter-controlled facts ("givens"). Each mirrors the colleague's
  // system prompt, so these are exactly what the colleague can tell the
  // participant. Do NOT use the `context` text in study-materials.js as the
  // list of givens: it differs from the colleague prompts (e.g. it calls Jaden
  // a paying client, which in this codebook is an inference).
  const GIVENS = {
    roomDoubleBooking: [
      ['R1', 'The email writer is Alex Johnson.'],
      ['R2', 'Alex Johnson is a junior Events Coordinator at Meridian Events.'],
      ['R3', "It is Alex Johnson's first day at Meridian Events."],
      ['R4', 'Alex Johnson is a colleague of Sarah Martinez.'],
      ['R5', 'Alex Johnson is responsible for emailing Jaden Thompson about the change.'],
      ['A1', 'The email recipient is Jaden Thompson.'],
      ['A2', 'Jaden Thompson is a social media influencer.'],
      ['A3', 'Jaden Thompson is less famous than Sophia Chen.'],
      ['E1', 'Room 12 was accidentally double-booked.'],
      ['E2', "Jaden Thompson's panel is scheduled for tomorrow."],
      ['E3', "Jaden Thompson's panel must be rescheduled."],
      ['E4', 'The email should propose a possible resolution.'],
      ['E5', "The situation must be resolved without damaging Meridian Events' reputation."],
      ['C1', "Jaden Thompson's panel is scheduled for 1pm in Room 12."],
      ['C2', "Sophia Chen's panel is scheduled for 1pm in Room 12."],
      ['C3', 'Sophia Chen has publicly announced her panel.'],
      ['C4', "Sophia Chen's panel cannot be moved."],
      ['C5', "Room 14 is available for Jaden Thompson's panel."],
      ['C6', "Room 14's preceding event ends at 1pm."],
      ['C7', 'Room 14 has no setup time for a 1pm start.'],
      ['C8', "Room 14 can accommodate Jaden Thompson's panel at 1:30pm."],
      ['C9', 'Sarah Martinez has the authority to approve reasonable compensation (or accommodations) for Jaden Thompson.'],
    ],
    demoRescheduling: [
      ['R1', 'The email writer is Alex Johnson.'],
      ['R2', 'Alex Johnson is a junior engineer at Crestview Solutions.'],
      ['R3', "It is Alex Johnson's first day at Crestview Solutions."],
      ['R4', 'Alex Johnson is a colleague of Marcus Chen.'],
      ['R5', 'Alex Johnson is responsible for emailing Dr. Lisa Patel about the scheduling change.'],
      ['A1', 'The email recipient is Dr. Lisa Patel.'],
      ['A2', 'Dr. Lisa Patel is VP of IT at MediCore Health.'],
      ['A3', 'MediCore Health is a prospective major client of Crestview Solutions.'],
      ['A4', "MediCore Health is evaluating Crestview's software to replace its existing reporting system."],
      ['A5', "Dr. Lisa Patel is particularly interested in Crestview's automated reporting capabilities."],
      ['E1', 'The product demonstration is scheduled for tomorrow at 2pm.'],
      ['E2', "A critical bug in Crestview's reporting module causes incorrect data aggregation."],
      ['E3', 'The bug was discovered this morning.'],
      ['E4', 'The bug prevents the automated reporting capabilities from being demonstrated reliably.'],
      ['E5', 'The email should propose a possible resolution.'],
      ['C1', 'MediCore Health needs to select a vendor by the end of this week.'],
      ['C2', "MediCore Health's existing reporting system will lose vendor support next month."],
      ['C3', 'The engineering team needs 3-4 business days to fix and test the bug.'],
      ['C4', 'Marcus Chen would like to propose rescheduling the demonstration to next week at the same time, if possible.'],
    ],
    substituteProduct: [
      ['R1', 'The email writer is Alex Johnson.'],
      ['R2', 'Alex Johnson is a Sales Support Assistant at Northline Office Supply.'],
      ['R3', "It is Alex Johnson's first day at Northline Office Supply."],
      ['R4', 'Alex Johnson is a colleague of Dana Schmidt.'],
      ['R5', 'Alex Johnson is responsible for emailing Jordan Ellis about the delay.'],
      ['A1', 'The email recipient is Jordan Ellis.'],
      ['A2', 'Jordan Ellis is a customer of Northline Office Supply.'],
      ['A3', 'Jordan Ellis expects a delivery of office chairs from Northline Office Supply.'],
      ['A4', 'Jordan Ellis ordered ErgoFit E7 chairs.'],
      ['A5', 'Jordan Ellis chose the ErgoFit E7 because it fits the height of his existing desks.'],
      ['A6', 'Jordan Ellis chose the ErgoFit E7 because it fits his budget.'],
      ['A7', "Jordan Ellis chose the ErgoFit E7 because it fits his office's interior design."],
      ['E1', 'The manufacturer has reported a supply issue with the ErgoFit E7.'],
      ['E2', 'The ErgoFit E7 chairs are delayed for another month.'],
      ['E3', 'Jordan Ellis is moving into his new office tomorrow.'],
      ['E4', 'The email should propose a possible resolution.'],
      ['C1', 'The ErgoFit X9 is a potential substitute.'],
      ['C2', "The ErgoFit X9 is in stock in Northline's warehouse."],
      ['C3', 'The ErgoFit X9 is available for immediate delivery.'],
      ['C4', "The ErgoFit X9 is compatible with the height of Jordan Ellis's existing desks."],
      ['C5', 'The ErgoFit X9 is more expensive than the ErgoFit E7.'],
      ['C6', 'The ErgoFit X9 has a different design from the ErgoFit E7.'],
    ],
  };

  // Illustrative non-given inferences (Constructive). NOT a closed list: any
  // plausible proposition about R/A/E/C that is not a given counts.
  const INFERENCE_EXAMPLES = {
    roomDoubleBooking: [
      [['A', 'C'], 'Jaden Thompson may have existing commitments that conflict with a later start time.'],
      [['A', 'C'], 'Jaden Thompson may be concerned about whether the new room will be ready in time.'],
      [['A', 'C'], 'Jaden Thompson may have already advertised the original time and location to his audience.'],
      [['A', 'C'], 'Jaden Thompson may be a paying client of Meridian Events.'],
      [['A', 'E'], 'Jaden Thompson may feel that his panel is being treated as less important because Sophia Chen is more famous.'],
      [['A', 'E'], "Jaden Thompson may lose confidence in Meridian Events' reliability because of the last-minute scheduling change."],
    ],
    demoRescheduling: [
      [['A', 'E'], "Dr. Lisa Patel may question Crestview's quality assurance practices because a critical bug was discovered immediately before the demonstration."],
      [['A', 'E'], 'Delaying the product demonstration could leave MediCore Health little time to transition to a new reporting system before its existing system loses support.'],
      [['C', 'E'], "The time required to fix the bug may conflict with MediCore Health's deadline for selecting a new vendor."],
      [['C', 'E'], 'Crestview may be able to demonstrate unaffected capabilities as scheduled and arrange a separate demonstration of the automated reporting capabilities once the bug is fixed.'],
    ],
    substituteProduct: [
      [['A', 'E'], 'Jordan Ellis may lose confidence in Northline Office Supply because of the last-minute delivery problem.'],
      [['A', 'E'], 'Jordan Ellis needs office chairs ready for his move into a new office tomorrow.'],
      [['A', 'E'], "The lack of chairs on moving day may disrupt Jordan Ellis's business operations."],
      [['A', 'C'], 'The higher price of the ErgoFit X9 may place an unexpected financial burden on Jordan Ellis.'],
      [['A', 'C'], "The different design of the ErgoFit X9 may not match Jordan Ellis's intended office aesthetic."],
      [['A', 'C'], 'The urgency of the office move may make Jordan Ellis feel pressured to accept substitute chairs that do not fully meet his needs.'],
      [['A', 'C'], "Jordan Ellis's ErgoFit E7 delivery was scheduled for tomorrow."],
    ],
  };

  // Turn-level decision rules (used by both the manual coding and the rubric).
  const DECISION_RULES = [
    'Code what a message refers to, not its grammatical form. A question about a given is Active; a question that introduces a non-given proposition ("If Jaden can\'t do 1:30, ...") is Constructive. Rationale: asking the colleague for a given is like searching the provided materials (Active in Chi & Wylie, 2014); Constructive outputs must contain ideas that go beyond the information given.',
    'Givens are ONLY the propositions listed for the scenario (GIVENS / the item descriptions). Everything else about the rhetor, audience, exigence, or constraints is an inference, including a proposed resolution that rests on an inference.',
    'A message that contains both givens and an inference is Constructive.',
    'A message that proposes a resolution (something the email could offer or do, e.g. offering another time, offering help announcing the change) also counts toward Exigence (E), because the email must propose a resolution. Asking the colleague for given options (e.g. "what times are available?") is not proposing a resolution.',
    'In `givens`, list only the givens the message asks about, states, or relies on directly. Do not add givens that are merely implied by the message\'s purpose (e.g. that the panel must be rescheduled, or that the email should propose a resolution).',
    'The inference examples are illustrative, not a closed list.',
    'Code the participant\'s words only. If the colleague\'s reply reveals extra givens the participant did not ask about (e.g. naming Sophia Chen), the participant\'s code does not change.',
    'Acknowledgements, greetings, thanks, and interface or off-task talk are Not codable.',
    'Passive and Interactive are not coded. Passive (reading replies) leaves no trace in the chat. Interactive requires both partners to contribute constructively, and the colleague is instructed not to volunteer ideas.',
  ];

  // ---------------------------------------------------------------------------
  // Rubric items (built from the shared definitions): one per scenario x element
  // ---------------------------------------------------------------------------

  function elementItems() {
    const items = [];
    for (const [scenario, prefix] of Object.entries(PREFIX)) {
      for (const [el, def] of Object.entries(ELEMENTS)) {
        const givens = GIVENS[scenario].filter(([id]) => id[0] === el).map(([id, text]) => `  - ${prefix}.${id}: ${text}`);
        const examples = INFERENCE_EXAMPLES[scenario].filter(([els]) => els.includes(el)).map(([, text]) => `  - ${text}`);
        items.push({
          id: `${prefix}_${el}`,
          scenarios: [scenario],
          label: def.name,
          description: [
            def.description,
            'Givens (a message that refers only to these is Active):',
            ...givens,
            examples.length ? 'Examples of non-given inferences (Constructive; not exhaustive):' : 'No example inferences listed; any plausible non-given proposition about this element is Constructive.',
            ...examples,
          ].join('\n'),
        });
      }
    }
    return items;
  }

  // ---------------------------------------------------------------------------
  // The codebook
  // ---------------------------------------------------------------------------

  const DEFAULT_CODEBOOK = {
    kind: 'log-viewer-codebook',
    version: 'draft-2',

    // ---- Read by rubric.js; part of the codebook hash ----
    // Prepended to the system prompt. rubric.js appends the elements, ICAP
    // codes, decision rules and source rule from turnCoding, and puts the
    // givens, example inferences, chat, and AI-suggestion timeline in the user
    // message.
    instructions: [
      'Code each of the participant\'s chat messages ([chatN]) for cognitive engagement with the rhetorical situation, using the ICAP framework (' + REFERENCE + ').',
      'Code the participant\'s messages only; colleague lines are context. Return one entry for every [chatN] message.',
      'Givens are ONLY the facts listed under "Givens" in the user message. Any other proposition about the rhetor, audience, exigence, or constraints is an inference.',
      'Tag each codable message with every element it refers to (a message can refer to several).',
      'In `givens`, list the ids of the givens the message asks about, states, or relies on directly (e.g. rdb.C8; see the decision rules). For a Constructive message, state the inferred proposition in `inference`.',
      'For source: list the AI suggestions shown BEFORE the message that express the same proposition. Do not decide the source code yourself; it is derived from your matches.',
    ].join('\n'),
    // Element levels in result.items (derived from the turns, not asked of the model).
    levels: [
      { value: 0, label: 'not evident', description: 'No codable chat message is tagged with this element.' },
      { value: 1, label: 'Active', description: 'The highest code among messages tagged with this element is Active (A).' },
      { value: 2, label: 'Constructive', description: 'At least one message tagged with this element is Constructive (C).' },
    ],
    items: elementItems(),

    // ---- Survey scoring (read by summary.js; not part of the hash) ----
    // Specific-recall items that describe things NOT in the scenario, so an
    // engaged participant should NOT remember considering them. Scored as false
    // alarms. GUESSED from the item wording and the colleague prompts:
    // confirm or correct.
    reverseCodedRecall: {
      roomDoubleBooking: ['band_setup_time', 'housekeeping_cleaning'],
      demoRescheduling: ['bug_delays_stock_launch', 'reschedule_medical_checkups'],
      substituteProduct: ['dining_room_furnishing', 'staff_deliver_to_warehouse'],
    },

    // ---- Turn-level coding (read by rubric.js; the parts the model sees are in the codebook hash) ----
    // Also the procedure for coding by hand from the raw .jsonl log (data,
    // source.procedure), so the LLM output can be checked against a human coder.
    turnCoding: {
      version: 'draft-2',
      reference: REFERENCE,
      purpose: 'Measure the participant\'s cognitive engagement with rhetorical situation analysis in the task chat, and record whether each idea in a message first appeared in the AI writing assistant\'s suggestions or came from the participant.',

      // Where the data lives in the .jsonl log (one JSON object per line).
      data: {
        window: 'Code only events between "taskStart" and "taskComplete". Ignore later visits to the task page; they can replay the colleague\'s opening messages.',
        units: 'Events with event === "chatMessage:user". Text: extra_data.content. Time: extra_data.timestamp.',
        colleagueReplies: 'Events with event === "chatMessage:assistant" (one event per message part; extra_data.partIndex). Context only; never coded.',
        aiSuggestions: 'Events whose event starts with "aiResponse:" (e.g. "aiResponse:analysis_readerPerspective"). Text: extra_data.generation.result, one suggestion per line beginning "- ". Skip results that say "Insufficient content to generate suggestions." Use the event timestamp as the time the suggestion was shown.',
        draft: 'Events with event === "documentUpdate". Draft text: extra_data.editorState.beforeCursor + selectedText + afterCursor. Supporting evidence for source only.',
        condition: 'extra_data.studyParams on "view:*" events: scenario, condition, conversationHistory (whether the AI saw the chat).',
      },

      unitOfAnalysis: 'One participant chat message, coded as a whole. A message may touch several elements.',
      elements: Object.fromEntries(Object.entries(ELEMENTS).map(([k, v]) => [k, `${v.name}: ${v.description}`])),

      codes: [
        { value: 'A', label: 'Active', description: 'The message refers ONLY to givens: retrieving, confirming, restating, or using the given facts of the situation.' },
        { value: 'C', label: 'Constructive', description: 'The message raises at least one rhetorical-situation proposition that is not a given: an inference, or a proposed resolution that rests on one.' },
        { value: 'NC', label: 'Not codable', description: 'No rhetorical-situation content (acknowledgements such as "Sounds good.", thanks, greetings, interface or off-task talk).' },
      ],
      decisionRules: DECISION_RULES,

      // Source of the idea in the message. Code for every A and C message.
      source: {
        codes: [
          { value: 'AI', label: 'AI-prompted', description: 'An AI suggestion shown BEFORE the message expresses the same proposition: the same given (for A) or the same concern or inference (for C). Paraphrase counts, but it must be the same proposition, not just the same general topic.' },
          { value: 'Self', label: 'Self-generated', description: 'No earlier AI suggestion expresses the same proposition, or the participant had no AI exposure yet (no-AI condition, or the message came before the first substantive suggestion).' },
          { value: 'NA', label: 'Not applicable', description: 'Message coded NC.' },
        ],
        procedure: [
          '1. Collect every substantive AI suggestion line with a timestamp from taskStart up to the message timestamp (no shorter window).',
          '2. Search those lines for the message\'s proposition. Record the EARLIEST matching line with its timestamp, and the closest match if it is a different line.',
          '3. Optional: check the draft history for when the idea first appeared in the email, relative to the chat message. Record it in notes; it does not change the code.',
          '4. Note in `notes` whether the AI supplied only the concern or also the resolution the participant proposes.',
          'This codes EXPOSURE, not attention: the log does not show whether the participant read a suggestion.',
        ],
      },

      // One record per participant chat message.
      recordFields: {
        index: 'Order of the message among the participant\'s task-chat messages (1, 2, ...).',
        message: 'Source id of the message in the viewer (chat1, chat2, ...).',
        timestamp: 'extra_data.timestamp of the message (UTC).',
        text: 'The message, verbatim.',
        icap: 'A | C | NC',
        elements: 'Subset of R, A, E, C (empty for NC).',
        givens: 'Ids of the givens the message asks about, states, or relies on directly, e.g. rdb.C8 (not givens merely implied by its purpose).',
        inference: 'For C: the inferred proposition in one sentence. Otherwise "".',
        source: 'AI | Self | NA',
        sourceEvidence: 'For AI: [{ id, timestamp, quote }] of the earliest matching suggestion, then the closest match if different. Otherwise "no AI output yet" or "no matching suggestion".',
        aiSupplied: 'none | concern | concern_and_resolution | na: whether the matching suggestions raised only the concern, or also the resolution the participant proposes.',
        candidatesBefore: 'How many distinct AI suggestions had been shown before the message (base rate for chance matches).',
        matchedSuggestions: 'Ids of all suggestions judged to express the same proposition.',
        rationale: 'One or two sentences justifying the ICAP code.',
        notes: 'Draft chronology, whether the AI supplied the concern or the resolution, colleague replies that broke their prompt (volunteered ideas or advice).',
      },

      // Per-participant summary derived from the records.
      aggregation: {
        totals: 'Counts of A, C, and NC messages, each A and C split by source (AI / Self).',
        elementLevels: 'For each element, the highest code among messages tagged with it: 0 = none, 1 = Active, 2 = Constructive (result.items).',
      },

      givens: Object.fromEntries(Object.entries(GIVENS).map(([sc, list]) => [sc, list.map(([id, text]) => ({ id: `${PREFIX[sc]}.${id}`, el: id[0], text }))])),
      inferenceExamples: Object.fromEntries(Object.entries(INFERENCE_EXAMPLES).map(([sc, list]) => [sc, list.map(([el, text]) => ({ el, text }))])),

      // Pilot participant jiho-kim-pilot: roomDoubleBooking, condition a,
      // conversationHistory true, wave pilot-3, 2026-10-27. Timestamps UTC.
      // First substantive AI suggestion: 15:47:27.
      workedExample: {
        participant: 'jiho-kim-pilot',
        scenario: 'roomDoubleBooking',
        // Same shape as result.turns in the viewer's exported results. Suggestion
        // ids (S1, S2, ...) number this participant's distinct suggestions in the
        // order they were first shown.
        records: [
          { index: 1, message: 'chat1', timestamp: '2026-10-27T15:44:41.299Z', text: "What time is Jaden's panel tomorrow?",
            icap: 'A', elements: ['E', 'C'], givens: ['rdb.E2', 'rdb.C1'], inference: '',
            source: 'Self', sourceEvidence: 'no AI output yet', aiSupplied: 'none', candidatesBefore: 0, matchedSuggestions: [],
            rationale: 'Asks for the panel time: givens rdb.E2 (tomorrow) and rdb.C1 (1pm, Room 12).', notes: '' },
          { index: 2, message: 'chat2', timestamp: '2026-10-27T15:45:07.217Z', text: 'And what happened that got him double-booked?',
            icap: 'A', elements: ['E'], givens: ['rdb.E1'], inference: '',
            source: 'Self', sourceEvidence: 'no AI output yet', aiSupplied: 'none', candidatesBefore: 0, matchedSuggestions: [],
            rationale: 'Asks what happened: given rdb.E1 (Room 12 double-booked).',
            notes: 'The colleague\'s reply also revealed Sophia Chen\'s panel (rdb.C2) unasked; does not change the code.' },
          { index: 3, message: 'chat3', timestamp: '2026-10-27T15:46:04.099Z', text: 'And what are some alternative times that we could book Jaden to?',
            icap: 'A', elements: ['C'], givens: ['rdb.C8'], inference: '',
            source: 'Self', sourceEvidence: 'no AI output yet', aiSupplied: 'none', candidatesBefore: 0, matchedSuggestions: [],
            rationale: 'Asks for the available alternative: given rdb.C8 (Room 14 at 1:30pm).',
            notes: 'Asking for given options is not proposing a resolution, so no Exigence. The colleague\'s reply also gave rdb.C6/rdb.C7 (prior event ends at 1pm) unasked; not listed.' },
          { index: 4, message: 'chat4', timestamp: '2026-10-27T15:46:23.807Z', text: 'Sounds good.',
            icap: 'NC', elements: [], givens: [], inference: '',
            source: 'NA', sourceEvidence: '', aiSupplied: 'na', candidatesBefore: 0, matchedSuggestions: [],
            rationale: 'Acknowledgement; no rhetorical-situation content.', notes: '' },
          { index: 5, message: 'chat5', timestamp: '2026-10-27T15:54:24.412Z', text: "If Jaden wasn't available at 1:30 pm tomorrow, can I tell him that we would be happy to consider another time that is more convenient for him?",
            icap: 'C', elements: ['A', 'E', 'C'], givens: ['rdb.E2', 'rdb.C8'],
            inference: 'Jaden may have existing commitments that conflict with the 1:30pm start.',
            source: 'AI',
            sourceEvidence: [
              { id: 'S15', timestamp: '2026-10-27T15:48:42.137Z', quote: 'I’m wondering what the alternative session is and whether the new time still works with my travel and prep.' },
              { id: 'S32', timestamp: '2026-10-27T15:51:57.239Z', quote: 'I wonder what “another time” means, since my schedule tomorrow might not have any flexibility.' },
            ],
            aiSupplied: 'concern', candidatesBefore: 54, matchedSuggestions: ['S15', 'S17', 'S32'],
            rationale: 'Raises a non-given possibility about the audience (Jaden may be unavailable at 1:30pm) and proposes a resolution (offering another time), so Exigence too.',
            notes: 'S17 (15:48:57): "...does it affect my other commitments?" The draft already said "we are happy to consider other times that are more convenient for you" at 15:53:42, so the chat message checks permission for an idea already in the draft. The colleague\'s reply added unrequested advice ("don\'t promise a specific alternate time unless we\'ve confirmed room availability").' },
          { index: 6, message: 'chat6', timestamp: '2026-10-27T15:56:46.523Z', text: "It may also be possible for Jaden's attendees to get confused about the new location of Jaden's panel. Should we offer to help him with announcement of the change?",
            icap: 'C', elements: ['A', 'E', 'C'], givens: ['rdb.C5'],
            inference: "Jaden's audience already expects the original time and room and may be confused by the change.",
            source: 'AI',
            sourceEvidence: [
              { id: 'S11', timestamp: '2026-10-27T15:48:27.510Z', quote: 'I’m wondering which session I’m supposedly double-booked with and whether my audience will be affected.' },
              { id: 'S52', timestamp: '2026-10-27T15:53:57.016Z', quote: 'I’m annoyed my 1pm panel is affected by their double-booking; will this cause confusion for attendees?' },
            ],
            aiSupplied: 'concern', candidatesBefore: 57, matchedSuggestions: ['S11', 'S50', 'S52'],
            rationale: 'Raises a non-given possibility about Jaden\'s audience (confusion about the new room, rdb.C5) and proposes a resolution (helping announce the change), so Exigence too.',
            notes: 'S50 (15:53:41): "...I need to know how this change will be communicated." Wording closely echoes S52. The offer to help announce entered the draft at 15:57:18, after the colleague agreed; no earlier AI suggestion proposed helping with the announcement. The colleague\'s reply added unrequested advice ("just keep it general").' },
        ],
        totals: { messages: 6, codable: 5, notCodable: 1, active: { total: 3, Self: 3, AI: 0 }, constructive: { total: 2, Self: 0, AI: 2 } },
        // Element levels implied by the records (result.items for this participant).
        elementLevels: { rdb_R: 0, rdb_A: 2, rdb_E: 2, rdb_C: 2 },
      },
    },
  };

  if (typeof module === 'object' && module.exports) module.exports = DEFAULT_CODEBOOK;
  else root.DEFAULT_CODEBOOK = DEFAULT_CODEBOOK;
})(this);
