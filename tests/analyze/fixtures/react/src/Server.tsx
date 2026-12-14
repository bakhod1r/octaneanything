'use server';
import React from 'react';

export default async function Report() {
  const data = await fetch('/x').then((r) => r.text());
  return <pre>{data}</pre>;
}
