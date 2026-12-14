import { Component } from 'preact';

export class Legacy extends Component<{ label: string }> {
  render() {
    return <b>{this.props.label}</b>;
  }
}
