
let scoremidi = [
  { name: 'Sunny Day', url: 'sunny_day.mid', degree: 5 },
  { name: 'Waiting for You After Class', url: 'waiting_after_class.mid', degree: 3 }
]

scoremidi.forEach(score => {
  score.url = 'static/midi/' + score.url
  score.playing = false
})

export default scoremidi
