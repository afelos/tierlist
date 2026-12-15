import { Component, type ReactNode } from 'react'

/** If something breaks, say so and offer a way back, instead of leaving a blank screen. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {}

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error) {
    localStorage.setItem('last-error', `${new Date().toISOString()} ${error.message}`)
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <div className="center">
        <div className="stack login">
          <h2>Something went wrong</h2>
          <p className="muted small">{error.message}</p>
          <p className="small">Your lists are safe.</p>
          <button className="primary" onClick={() => {
            location.hash = '#/'
            this.setState({ error: undefined })
          }}>Back to my lists</button>
          <button onClick={() => location.reload()}>Reload</button>
        </div>
      </div>
    )
  }
}
