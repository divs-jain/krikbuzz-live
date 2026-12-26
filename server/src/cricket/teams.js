// The two invented teams of the demo match. 11 players each, in batting order.
// The last 5 players bowl, one over each, so nobody bowls two overs in a row.

const TEAMS = {
  'Mumbai Meteors': [
    'Arjun Rao', 'Kabir Shah', 'Rohan Iyer', 'Vikram Nair', 'Dev Malhotra', 'Sameer Khan',
    'Ishaan Gupta', 'Nikhil Joshi', 'Aditya Menon', 'Karan Bhatt', 'Pranav Desai',
  ],
  'Chennai Comets': [
    'Surya Pillai', 'Manav Reddy', 'Tarun Krishnan', 'Harsh Verma', 'Yash Kulkarni', 'Rahul Pandey',
    'Siddharth Das', 'Omkar Patil', 'Varun Sethi', 'Zaid Ansari', 'Mohit Chauhan',
  ],
};

export function getTeam(name) {
  const players = TEAMS[name];
  if (!players) throw new Error(`Unknown team: ${name}`);
  return { name, battingOrder: players, bowlers: players.slice(-5) };
}
