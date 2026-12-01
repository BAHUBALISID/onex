name: Bug Report
description: Report a bug in rendering, PDF optimization, fonts, or security
title: "[Bug]: "
labels: ["bug"]
body:
  - type: textarea
    id: description
    attributes:
      label: What happened?
      description: Clear summary of the unexpected behavior.
    validations:
      required: true
  - type: textarea
    id: repro
    attributes:
      label: Minimal reproduction
      description: HTML snippet, script, or CLI command that reproduces the bug.
    validations:
      required: true
  - type: textarea
    id: doctor
    attributes:
      label: Output of `npx onex doctor --json`
      render: json
  - type: input
    id: version
    attributes:
      label: onex-pdf version
      placeholder: "1.3.0"
    validations:
      required: true
