import React from 'react';
import ReactDOM from 'react-dom';

export class Legacy extends React.Component {
  render() {
    return <div>{this.props.name}</div>;
  }
}
Legacy.defaultProps = { name: 'x' };

ReactDOM.render(<Legacy />, document.getElementById('root'));
