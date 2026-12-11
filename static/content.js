// Keep the full pitch and facts for the panel. The founder sees the shorter
// pitch, four talking points and the investment offer in all three views.
export const STARTUPS = [
  {
    id: 'studynest', hue: '#294b7b', name: 'StudyNest',
    investment: '€50,000', share: '10%',
    shortPitch: 'Our app helps students find quiet study spots and study partners in their building.',
    pitch: 'An app that matches students with quiet study spots and study partners in their own building.',
    stats: [
      ['pin', 'Launch', '4 months ago in Leiden'],
      ['coin', 'Customers', '200 people pay €3 a month'],
      ['users', 'Team of 3', '2 developers and 1 designer'],
      ['rival', 'Competition', 'The library’s booking system'],
    ],
    facts: ['Launched 4 months ago in Leiden', '200 paying users at €3 per month', 'Team: 2 developers, 1 designer',
      'Competitors: university library booking system', 'Asking: €50,000 for 10%'],
  },
  {
    id: 'fridgeshare', hue: '#246454', name: 'FridgeShare',
    investment: '€80,000', share: '15%',
    shortPitch: 'Our smart stickers show whose food is in the fridge and help housemates waste less.',
    pitch: 'A smart shared-fridge sticker system so student houses stop wasting and stealing each other\'s food.',
    stats: [
      ['users', 'Trial', '12 student houses'],
      ['trend', 'Results', '30% less food waste'],
      ['coin', 'Cost', '€8 to make each set'],
      ['sales', 'Sales', 'No sales yet'],
    ],
    facts: ['Pilot in 12 student houses', 'Food waste down 30% in the pilot', 'Hardware cost €8 per sticker set',
      'No revenue yet', 'Asking: €80,000 for 15%'],
  },
  {
    id: 'bikedoc', hue: '#b3422a', name: 'BikeDoc',
    investment: '€120,000', share: '20%',
    shortPitch: 'Book a repair in our app and we’ll come to fix your bike within two hours.',
    pitch: 'A van that repairs your bike at your door within 2 hours, booked through an app.',
    stats: [
      ['bike', 'Repairs', '300 so far with 1 van'],
      ['coin', 'Per repair', '€25 price, €17 cost'],
      ['users', 'Team of 3', '1 mechanic and 2 students'],
      ['rival', 'Competition', 'Large bike shops'],
    ],
    facts: ['1 van, 300 repairs so far', 'Average repair €25, cost €17', 'Team: 1 mechanic, 2 students',
      'Big bike shops are starting similar services', 'Asking: €120,000 for 20%'],
  },
  {
    id: 'plantpal', hue: '#3d6244', name: 'PlantPal',
    investment: '€60,000', share: '12%',
    shortPitch: 'We mail you a new houseplant each month. Our AI tells you when to water it.',
    pitch: 'A subscription that sends a new easy houseplant each month, with an AI that tells you when to water it.',
    stats: [
      ['users', 'Subscribers', '90 paying customers'],
      ['mail', 'Email list', '1,500 sign-ups'],
      ['coin', 'Price', '€14 a month'],
      ['trend', 'Growth', '20% each month'],
    ],
    facts: ['1,500 email sign-ups, 90 subscribers', '€14 per month', 'Plants delivered by post',
      'Growing 20% per month', 'Asking: €60,000 for 12%'],
  },
];

// Phase 1: 4 cues x 2 pitch lines = 8 clips. One investor shows the cue after the line.
export const CLIPS = [
  { id: 'C1', cue: 'nod', investor: 'vision', line: 'Our app helps students find a quiet place to study in their own building.' },
  { id: 'C2', cue: 'nod', investor: 'cautious', line: 'We’ll start in Leiden and Delft, then expand to other university cities.' },
  // Leave the booking or pricing detail open without relying on unfamiliar words.
  { id: 'C3', cue: 'tilt', investor: 'vision', line: 'Students book a study spot first and find out where it is later.' },
  { id: 'C4', cue: 'tilt', investor: 'numbers', line: 'Students pay us each month, but the library sets the price.' },
  { id: 'C5', cue: 'frown', investor: 'cautious', line: 'We already have two hundred paying customers.' },
  { id: 'C6', cue: 'frown', investor: 'numbers', line: 'We expect to reach one million users in our first six months.' },
  { id: 'C7', cue: 'smile', investor: 'numbers', line: 'We’ve earned thirty percent more each month since we started.' },
  { id: 'C8', cue: 'smile', investor: 'vision', line: 'Every student we interviewed said they would use this every week.' },
];
