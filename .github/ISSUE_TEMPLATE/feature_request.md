name: Feature Request
description: Suggest an improvement or new capability for ONEX
title: "[Feature]: "
labels: ["enhancement"]
body:
  - type: textarea
    id: problem
    attributes:
      label: Use case / Problem
      description: Describe what you are trying to build and what is missing today.
    validations:
      required: true
  - type: textarea
    id: solution
    attributes:
      label: Proposed API or behavior
      description: Example code or CLI usage if you have one in mind.
