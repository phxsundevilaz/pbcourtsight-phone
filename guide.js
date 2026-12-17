// Tagging guide (#guide): one set of definitions, so every tagged game means the same thing.
// The AI learns from these labels; consistency matters more than volume.
(() => {
  const SECTIONS = [
    ['Rallies', [
      ['Rally start', 'The moment the server hits the ball. Faults and lets count as rallies only if the serve was hit.'],
      ['Rally end', 'When the ball is dead: second bounce, into the net, out, or a body hit. Not when the players stop walking.'],
      ['Final shot', 'The last shot that was hit. A winner means the other team couldn\'t return it (an ace is a winning serve).'],
    ]],
    ['How the rally ended', [
      ['Winner', 'The hitter\'s team won the point with that shot: untouched, or the opponent got a paddle on it but couldn\'t keep it in play.'],
      ['Bag', 'The hitter\'s shot hit an opponent (body or clothing, not the paddle hand), intentional or not. The hitter\'s team wins the point; counted apart from winners.'],
      ['Into the net', 'The hitter\'s shot didn\'t clear the net (unforced).'],
      ['Out', 'The hitter\'s shot landed out (unforced). A ball that touches any part of a line is in.'],
      ['Forced error', 'The hitter missed, but only because the previous shot was hard to handle: a fast ball at the body, a ball far out of reach, or the hitter was off balance. If you hesitate, it\'s unforced.'],
    ]],
    ['Each shot', [
      ['Contact time', 'The frame where paddle meets ball. Step frame by frame with ‹ and › then tap Move hit to move the selected shot there (no need to delete and re-add it).'],
      ['Hitter', 'Who hit it. If a ball is clearly hit by both paddles, tag the one who sent it over.'],
      ['Forehand / backhand', 'The hitter\'s paddle side. A two-handed backhand is a backhand. Serves and overheads: forehand unless clearly backhand.'],
      ['Landing', 'Pause where the ball bounces, touch the ball, then tap Mark bounce. Only needed for serves, returns, third shots and the final shot. Others are optional. If the other team hit it out of the air, it never landed: tap No bounce, which also clears any dot you put there. Into the net: no landing (set for you when you pick Into the net). Out: do mark where it landed, however far out.'],
    ]],
    ['Shot types', [
      ['Serve', 'The first shot of every rally.'],
      ['Return', 'The second shot, always, whatever it looked like.'],
      ['ATP / Erne', 'Around the post, or an Erne (jumping or stepping outside the kitchen to volley).'],
      ['Overhead', 'Smash from above the head.'],
      ['Lob', 'Sent high over the opponents, meant to land behind them.'],
      ['Speed-up', 'During a soft exchange, a sudden hard attack at or past the opponents, usually from the kitchen line.'],
      ['Dink', 'Soft shot from at or near the kitchen line, meant to land in the opponents\' kitchen. Out of the air or off the bounce.'],
      ['Reset', 'Soft shot that blocks a hard ball and takes the pace off (defensive). Drop and reset look alike: a drop is chosen from an easy ball, a reset answers a hard one.'],
      ['Drop', 'Soft shot from mid-court or the baseline, meant to land in the kitchen. Includes third-shot drops.'],
      ['Drive', 'Hard, low shot off the bounce from mid-court or the baseline.'],
      ['Volley', 'Out of the air, and none of the above.'],
    ]],
  ];
  const RULE = 'When more than one type fits, pick the first one in this list.';

  window.guideView = function () {
    $('#crumb').textContent = '/ Tagging guide';
    app.innerHTML = `<div class="card" style="max-width:760px">
      <h2>Tagging guide <span class="muted" style="font-weight:400;font-size:14px">draft 2</span></h2>
      <p class="muted" style="margin-top:0">Use the same definitions in every game. A consistent "maybe" beats a perfect tag one day and a different one the next.</p>
      ${SECTIONS.map(([h, rows]) => `<h3>${esc(h)}</h3>${h === 'Shot types' ? `<p class="muted" style="margin-top:0">${esc(RULE)}</p>` : ''}
        <table class="sk-sum"><tbody>${rows.map(([k, v]) => `<tr><td style="white-space:nowrap;vertical-align:top"><b>${esc(k)}</b></td><td>${esc(v)}</td></tr>`).join('')}</tbody></table>`).join('')}
    </div>`;
  };
})();
