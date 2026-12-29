import { memo } from 'react';

// Reuse the offline wizard's original artwork as static, local SVG. The scene
// never loads an image, script, model response or external document.
export const HelloArtwork = memo(function HelloArtwork() {
  return (
    <svg className="hello-artwork" width="0" height="0" aria-hidden="true">
      <defs>
        <radialGradient id="teal">
          <stop stopColor="#18edc2" stopOpacity=".39"/>
          <stop offset=".48" stopColor="#0db997" stopOpacity=".14"/>
          <stop offset="1" stopColor="#0abda0" stopOpacity="0"/>
        </radialGradient>
        <radialGradient id="iris">
          <stop stopColor="#a75dff" stopOpacity=".45"/>
          <stop offset=".5" stopColor="#844eff" stopOpacity=".16"/>
          <stop offset="1" stopColor="#8548fb" stopOpacity="0"/>
        </radialGradient>
        <linearGradient id="rim">
          <stop stopColor="#263a56"/><stop offset=".06" stopColor="#142337"/>
          <stop offset=".18" stopColor="#070c16"/><stop offset=".36" stopColor="#35455c"/>
          <stop offset=".5" stopColor="#162535"/><stop offset=".71" stopColor="#080f1e"/>
          <stop offset=".88" stopColor="#182339"/><stop offset="1" stopColor="#435278"/>
        </linearGradient>
        <linearGradient id="dark" x2=".25" y2="1">
          <stop stopColor="#344361"/><stop offset=".6" stopColor="#0d1727"/><stop offset="1" stopColor="#1a2537"/>
        </linearGradient>
        <filter id="bloom" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="4"/></filter>
        <filter id="smudge" x="-80%" y="-100%" width="260%" height="300%"><feGaussianBlur stdDeviation="10"/></filter>
        <g id="base">
          <ellipse rx="178" ry="71" fill="none" stroke="currentColor" strokeDasharray="1 7" opacity=".47"/>
          <ellipse rx="157" ry="62" fill="none" stroke="currentColor" opacity=".23"/>
          <ellipse rx="144" ry="55" fill="#02050a" fillOpacity=".74" stroke="currentColor" strokeOpacity=".1"/>
          <ellipse rx="127" ry="46" cy="16" fill="#02050c" filter="url(#smudge)"/>
          <path d="M-126-4v14a126 45 0 0 0 252 0V-4Z" fill="url(#rim)" stroke="#576481" strokeWidth=".75"/>
          <ellipse rx="126" ry="45" cy="5" fill="none" stroke="currentColor" strokeWidth="4" filter="url(#bloom)"/>
          <ellipse rx="126" ry="45" cy="5" fill="none" stroke="currentColor" strokeWidth="1.6"/>
          <path d="M-126-9V0a126 45 0 0 0 252 0v-9Z" fill="url(#rim)"/>
          <ellipse rx="126" ry="45" cy="-9" fill="url(#dark)" stroke="#687792" strokeWidth="1.1"/>
          <ellipse rx="117" ry="41.8" cy="-9" fill="#070f1d" stroke="currentColor" strokeOpacity=".48"/>
          <ellipse rx="111" ry="39.5" cy="-9" fill="none" stroke="currentColor" strokeDasharray="1 6" opacity=".75" strokeWidth="2.5"/>
          <ellipse rx="101" ry="36" cy="-9" fill="#0a1421" stroke="currentColor" strokeWidth="2" opacity=".8"/>
          <ellipse rx="95" ry="33" cy="-9" fill="currentColor" opacity=".12"/>
          <ellipse rx="83" ry="28" cy="-9" fill="currentColor" filter="url(#smudge)" opacity=".46"/>
          <ellipse rx="75" ry="25" cy="-9" fill="none" stroke="currentColor" strokeOpacity=".6"/>
          <ellipse rx="60" ry="20" cy="-9" fill="currentColor" opacity=".45" filter="url(#bloom)"/>
          <path d="M-82 30q18 6 30 7m105 0q15-2 30-7" fill="none" stroke="currentColor" strokeWidth="2"/>
          <g fill="currentColor">
            <circle cx="0" cy="62" r="2.6"/><circle cx="157" r="2.4"/><circle cx="-157" r="2.4"/>
          </g>
        </g>
        <linearGradient id="glass" x1=".16" x2=".7" y2="1">
          <stop stopColor="#ccfff0"/><stop offset=".18" stopColor="#6cfbd6"/>
          <stop offset=".54" stopColor="#23cda4"/><stop offset=".78" stopColor="#059476"/>
          <stop offset="1" stopColor="#23d9bd"/>
        </linearGradient>
        <linearGradient id="edge">
          <stop stopColor="#55efdb"/><stop offset=".05" stopColor="#159383"/>
          <stop offset=".22" stopColor="#075764"/><stop offset=".42" stopColor="#14ba9e"/>
          <stop offset=".49" stopColor="#a1ffe7"/><stop offset=".53" stopColor="#2eefc9"/>
          <stop offset=".67" stopColor="#139685"/><stop offset=".92" stopColor="#034153"/>
          <stop offset="1" stopColor="#5df3e2"/>
        </linearGradient>
        <linearGradient id="inlay" x2="1" y2=".7"><stop stopColor="#00736b"/><stop offset="1" stopColor="#002e39"/></linearGradient>
        <path id="facet" d="M-89-7-15-44Q0-51 15-44L89-7Q103 0 89 7L15 44Q0 51-15 44L-89 7Q-103 0-89-7Z"/>
        <g id="tile">
          <path d="M-96 0v13q0 4 7 7l74 37q15 7 30 0l74-37q7-3 7-7V0Z" fill="url(#edge)" stroke="#7beed4" strokeWidth=".85"/>
          <use href="#facet" fill="url(#glass)" stroke="#c1fff0" strokeWidth="1.6"/>
          <use href="#facet" fill="none" stroke="#edfff9" opacity=".46" strokeWidth="1" transform="scale(.92)"/>
          <path d="m-91 9 76 38q15 7 30 0l76-38" stroke="#9effdf" strokeWidth="1.3" fill="none"/>
        </g>
        <linearGradient id="lilac" x1=".35" x2=".9" y2=".9"><stop stopColor="#fffaff"/><stop offset=".35" stopColor="#cca9ff"/><stop offset="1" stopColor="#8d54fc"/></linearGradient>
        <linearGradient id="violet" x1=".2" x2=".78" y2="1"><stop stopColor="#c189ff"/><stop offset=".63" stopColor="#6e3ff3"/><stop offset="1" stopColor="#35109d"/></linearGradient>
        <linearGradient id="prism" x1="0" x2=".86" y2=".82"><stop stopColor="#6f50ef"/><stop offset=".46" stopColor="#a384ff"/><stop offset="1" stopColor="#fdcdff"/></linearGradient>
        <linearGradient id="deep" x2=".4" y2="1"><stop stopColor="#321592"/><stop offset=".52" stopColor="#5231d4"/><stop offset="1" stopColor="#aa7bff"/></linearGradient>
        <linearGradient id="shard" x1="1" x2=".32" y2="1"><stop stopColor="#fbcaff"/><stop offset=".5" stopColor="#cb86ff"/><stop offset="1" stopColor="#5c1fde"/></linearGradient>
        <path id="star" d="M0-6Q.5-.5 6 0 .5.5 0 6-.5.5-6 0-.5-.5 0-6Z" fill="currentColor"/>
        <g id="hello-players">
          <g className="lead-art" transform="translate(230 223)" color="#57ffcd">
            <use href="#base"/>
            <ellipse rx="108" ry="16" cy="-12" fill="url(#teal)"/>
            <path d="M-70-16-95-96H95L70-16Q0 12-70-16" fill="currentColor" opacity=".1" filter="url(#smudge)"/>
            <use href="#tile" y="-91" opacity=".78"/>
            <use href="#facet" y="-94" fill="#0b554d" opacity=".8"/>
            <use href="#tile" y="-121" opacity=".9"/>
            <use href="#facet" y="-123" fill="#093e42" opacity=".69"/>
            <use href="#tile" y="-151"/>
            <path d="M-91-157-15-195Q-1-202 15-195L71-167Q13-182-61-129L-91-144Q-102-151-91-157" fill="#efffff" opacity=".24"/>
            <g transform="matrix(1.15 -.57 1.15 .57 -40 -151)" fill="url(#inlay)">
              <path d="M2 4h15a14 14 0 0 1 0 28H2l4.4-6H17a8 8 0 0 0 0-16H6.4Z"/>
              <path d="M3 15h14a3 3 0 1 1 0 6H3l2.2-3Z"/>
            </g>
            <g color="#efffff"><use href="#star" x="-86" y="-159"/><use href="#star" x="71" y="-138"/></g>
          </g>
          <g className="reviewer-art" transform="translate(850 223)" color="#b28aff">
            <use href="#base"/>
            <ellipse rx="83" ry="23" cy="-9" fill="url(#iris)"/>
            <ellipse rx="28" ry="7" cy="-12" fill="#d3acff" filter="url(#bloom)"/>
            <g transform="translate(0 -121)" strokeLinejoin="round">
              <path d="M0-99 83-12 78 17 0 91-78 17-83-12Z" fill="#ab83ff" filter="url(#smudge)" opacity=".42"/>
              <g stroke="#e9d6ff" strokeOpacity=".56" strokeWidth=".78">
                <path d="M0-99-83-12-26-27Z" fill="url(#lilac)"/>
                <path d="M0-99-26-27 25-29Z" fill="url(#prism)"/>
                <path d="M0-99 25-29 83-12Z" fill="url(#violet)"/>
                <path d="m-83-12 57-15-22 47-30-3Z" fill="url(#shard)"/>
                <path d="M-26-27 0 41 25-29Z" fill="url(#lilac)"/>
                <path d="M-26-27-48 20 0 41Z" fill="url(#violet)"/>
                <path d="M25-29 0 41 48 20Z" fill="url(#shard)"/>
                <path d="M25-29 83-12 78 17 48 20Z" fill="url(#deep)"/>
                <path d="M-78 17 0 91-48 20Z" fill="url(#deep)"/>
                <path d="M-48 20 0 91V41Z" fill="url(#prism)"/>
                <path d="M0 41V91L48 20Z" fill="url(#deep)"/>
                <path d="M48 20 0 91 78 17Z" fill="url(#violet)"/>
              </g>
              <path d="M-1-97-26-27-70-16ZM-26-27 0 41-10-18 25-29Z" fill="#fff" opacity=".35"/>
              <path d="m-83-12 57-15 51-2 58 17M0-99-26-27 0 41 25-29" stroke="#f4dcff" strokeWidth="1.45" fill="none" opacity=".9"/>
              <path d="M0-99 83-12 78 17 0 91-78 17-83-12Z" stroke="#eadcff" strokeWidth="1.5" fill="none"/>
              <g color="white"><use href="#star" transform="translate(-26 -27) scale(1.8)"/><use href="#star" x="25" y="-29"/><use href="#star" x="0" y="41"/></g>
            </g>
          </g>
        </g>
      </defs>
    </svg>
  );
});

export const HelloScene = memo(function HelloScene() {
  return (
    <svg className="practice-art" viewBox="0 -18 1080 325" aria-hidden="true">
      <ellipse cx="230" cy="177" rx="281" ry="231" fill="url(#teal)"/>
      <ellipse cx="850" cy="175" rx="282" ry="235" fill="url(#iris)"/>
      <use href="#hello-players" />
    </svg>
  );
});
