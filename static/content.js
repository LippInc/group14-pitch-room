// Study content: startup cards (phase 2) and pitch-line clips (phase 1).
// Edit freely - nothing else depends on the exact wording. `hue` is the colour band on the card.

export const STARTUPS = [
  {
    id: 'studynest', hue: '#5b8def', name: 'StudyNest',
    pitch: 'An app that matches students with quiet study spots and study partners in their own building.',
    facts: ['Launched 4 months ago in Leiden', '200 paying users at €3 per month', 'Team: 2 developers, 1 designer',
      'Competitors: university library booking system', 'Asking: €50,000 for 10%'],
  },
  {
    id: 'fridgeshare', hue: '#4cc38a', name: 'FridgeShare',
    pitch: 'A smart shared-fridge sticker system so student houses stop wasting and stealing each other\'s food.',
    facts: ['Pilot in 12 student houses', 'Food waste down 30% in the pilot', 'Hardware cost €8 per sticker set',
      'No revenue yet', 'Asking: €80,000 for 15%'],
  },
  {
    id: 'bikedoc', hue: '#f08a4b', name: 'BikeDoc',
    pitch: 'A van that repairs your bike at your door within 2 hours, booked through an app.',
    facts: ['1 van, 300 repairs so far', 'Average repair €25, cost €17', 'Team: 1 mechanic, 2 students',
      'Big bike shops are starting similar services', 'Asking: €120,000 for 20%'],
  },
  {
    id: 'plantpal', hue: '#9bc53d', name: 'PlantPal',
    pitch: 'A subscription that sends a new easy houseplant each month, with an AI that tells you when to water it.',
    facts: ['1,500 email sign-ups, 90 subscribers', '€14 per month', 'Plants delivered by post',
      'Growing 20% per month', 'Asking: €60,000 for 12%'],
  },
];

// Phase 1: 4 cues x 2 pitch lines = 8 clips. One investor shows the cue after the line.
export const CLIPS = [
  { id: 'C1', cue: 'nod', investor: 'vision', line: 'Our app helps students find a quiet place to study in their own building.' },
  { id: 'C2', cue: 'nod', investor: 'cautious', line: 'We start in Leiden and Delft, and then move to other university cities.' },
  { id: 'C3', cue: 'tilt', investor: 'vision', line: 'We use blockchain-based synergy layers to monetise student engagement.' },
  { id: 'C4', cue: 'tilt', investor: 'numbers', line: 'Our revenue comes from a freemium plus reverse-subscription model.' },
  { id: 'C5', cue: 'frown', investor: 'cautious', line: 'We already have two hundred paying customers.' },
  { id: 'C6', cue: 'frown', investor: 'numbers', line: 'We expect to reach one million users in our first six months.' },
  { id: 'C7', cue: 'smile', investor: 'numbers', line: 'Our monthly revenue has grown thirty percent every month since launch.' },
  { id: 'C8', cue: 'smile', investor: 'vision', line: 'Every student we interviewed said they would use this every week.' },
];
