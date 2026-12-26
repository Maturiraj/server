// Prikaz slike za dijeljenje usporedbe. next/og traži stilove u samim elementima.
export default function SlikaUsporedbe({ studiji }) {
  return (
    <div style={{
      width: 1200, height: 630, display: 'flex', flexDirection: 'column',
      background: '#07090f', position: 'relative', overflow: 'hidden',
      fontFamily: 'sans-serif', padding: '60px 64px',
    }}>
      {/* Orb decorations */}
      <div style={{
        position: 'absolute', top: -120, left: -80, width: 480, height: 480,
        borderRadius: '50%', display: 'flex',
        background: 'radial-gradient(circle,rgba(75,123,255,.3),transparent)',
        filter: 'blur(40px)',
      }}/>
      <div style={{
        position: 'absolute', bottom: -100, right: 100, width: 380, height: 380,
        borderRadius: '50%', display: 'flex',
        background: 'radial-gradient(circle,rgba(124,92,252,.25),transparent)',
        filter: 'blur(50px)',
      }}/>

      {/* Gradient bottom bar */}
      <div style={{
        position: 'absolute', bottom: 0, left: 0, right: 0, height: 4, display: 'flex',
        background: 'linear-gradient(90deg,#4b7bff,#7c5cfc,#e9b446)',
      }}/>

      {/* Logo */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 28, zIndex: 10 }}>
        <div style={{ width: 10, height: 10, borderRadius: '50%', background: '#4b7bff', boxShadow: '0 0 16px #4b7bff' }}/>
        <span style={{ fontSize: 18, fontWeight: 700, color: '#e4edff', letterSpacing: '-.02em' }}>
          Maturiraj.hr
        </span>
      </div>

      {/* Headline */}
      <div style={{
        fontSize: 48, fontWeight: 900, color: '#e4edff', letterSpacing: '-.03em',
        lineHeight: 1.05, marginBottom: 40, display: 'flex', flexDirection: 'column', zIndex: 10,
      }}>
        <span>Usporedio/la sam</span>
        <span style={{
          background: 'linear-gradient(120deg,#6b9bff,#a78bfa)',
          backgroundClip: 'text', color: 'transparent',
        }}>
          {studiji.length} studija za upis
        </span>
      </div>

      {/* Comparison cards */}
      <div style={{
        display: 'flex', gap: 14, flex: 1, alignItems: 'stretch', zIndex: 10,
      }}>
        {studiji.map(s => (
          <div key={s.id} style={{
            flex: 1, display: 'flex', flexDirection: 'column',
            padding: '22px 18px', borderRadius: 16,
            background: 'rgba(14,18,32,.85)',
            border: `1px solid ${s.color}44`,
            position: 'relative',
          }}>
            <div style={{
              position: 'absolute', top: 0, left: 0, right: 0, height: 3,
              background: s.color, borderRadius: '16px 16px 0 0', display: 'flex',
            }}/>
            <div style={{ fontSize: 36, marginBottom: 10, display: 'flex' }}>{s.sym}</div>
            <div style={{
              fontSize: 24, fontWeight: 800, color: '#e4edff', lineHeight: 1.2,
              letterSpacing: '-.01em', display: 'flex',
            }}>
              {s.naziv}
            </div>
            <div style={{ marginTop: 'auto', fontSize: 18, fontWeight: 700, color: s.color, display: 'flex' }}>
              {s.grad}
            </div>
          </div>
        ))}
      </div>

      {/* Footer CTA */}
      <div style={{
        marginTop: 24, display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        paddingTop: 18, borderTop: '1px solid rgba(255,255,255,.08)', zIndex: 10,
      }}>
        <span style={{ fontSize: 14, color: '#6a82a8', display: 'flex' }}>
          Pripremi se. Upiši faks.
        </span>
        <span style={{ fontSize: 14, fontWeight: 700, color: '#4b7bff', display: 'flex' }}>
          maturiraj.hr/prijemni →
        </span>
      </div>
    </div>
  )
}
