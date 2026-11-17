<script setup lang="ts">
import { ref } from "vue";
const form = ref({ signDate: "2026-11-03" });
const reward = ref({ points: 10 });
function submit() { return { signDate: form.value.signDate }; }
</script>
<template>
  <form @submit.prevent="submit">
    <input v-model="form.signDate" type="date">
    <output>{{ reward.points }}</output>
  </form>
</template>
